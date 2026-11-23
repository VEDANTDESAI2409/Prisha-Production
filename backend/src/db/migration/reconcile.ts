import type { Db, Document } from 'mongodb';
import type { SnapshotSqliteClient } from './snapshot';
import { MIGRATION_BATCH_SIZE, SQLITE_TO_MONGO_MAP, toMongoMigrationDocument, type MongoMigrationDocument } from './mapping';
import { normalizedDocumentDigest } from './runner';
import { getMongoBusinessFinancialSummary } from '../mongo/domains/finance';
import type { MongoDomainStore } from '../mongo/domains/common';

export interface CollectionReconciliation {
  expectedCount: number;
  actualCount: number;
  matchingDocuments: number;
  missingIds: string[];
  mismatchedIds: string[];
  extraCount: number;
  status: 'PASS' | 'FAIL' | 'INVALIDATED' | 'NEW_EMPTY';
}
export interface MongoReconciliationReport {
  formatVersion: 1;
  createdAt: string;
  status: 'PASS' | 'FAILED';
  snapshotSha256: string;
  collections: Record<string, CollectionReconciliation>;
  foreignKeyViolations: number;
  financials: { status: 'PASS' | 'FAIL'; sourcePaise: Record<string, number>; targetPaise: Record<string, number>; mismatches: string[] };
  inventory: { status: 'PASS' | 'FAIL'; source: Record<string, number>; target: Record<string, number>; mismatches: string[] };
  errors: string[];
}

export interface DocumentComparison { matchingDocuments: number; missingIds: string[]; mismatchedIds: string[] }
export function compareMigrationDocuments(expected: readonly MongoMigrationDocument[], actual: readonly MongoMigrationDocument[]): DocumentComparison {
  const actualById = new Map(actual.map(document => [document._id, document]));
  const missingIds: string[] = []; const mismatchedIds: string[] = []; let matchingDocuments = 0;
  for (const document of expected) {
    const found = actualById.get(document._id);
    if (!found) missingIds.push(document._id);
    else if (normalizedDocumentDigest(document) !== normalizedDocumentDigest(found)) mismatchedIds.push(document._id);
    else matchingDocuments += 1;
  }
  return { matchingDocuments, missingIds, mismatchedIds };
}

export function compareNumericTotals(source: Record<string, number>, target: Record<string, number>): { status: 'PASS' | 'FAIL'; mismatches: string[] } {
  const mismatches = Object.keys(source).filter(key => source[key] !== target[key]);
  return { status: mismatches.length ? 'FAIL' : 'PASS', mismatches };
}

function rowRecord(row: Record<string, unknown>): Record<string, unknown> { return Object.fromEntries(Object.entries(row)); }
function quoteIdentifier(value: string): string { return `"${value.replace(/"/g, '""')}"`; }
async function numberQuery(source: SnapshotSqliteClient, sql: string): Promise<number> { const rows = await source.execute(sql); return Number(rows.rows[0]?.value ?? 0); }
async function mongoSum(db: Db, collection: string, field: string, match: Document = {}): Promise<number> {
  const result = await db.collection<MongoMigrationDocument>(collection).aggregate<{ total: number }>([{ $match: match }, { $group: { _id: null, total: { $sum: `$${field}` } } }]).toArray();
  return Number(result[0]?.total ?? 0);
}

async function sourceFinancials(source: SnapshotSqliteClient): Promise<Record<string, number>> {
  const revenue = await numberQuery(source, "SELECT COALESCE(SUM(agreed_total_paise),0) AS value FROM orders WHERE is_deleted=0 AND status!='CANCELLED'");
  const received = await numberQuery(source, "SELECT COALESCE(SUM(CASE WHEN cp.payment_kind='REFUND' THEN -cp.amount_paise ELSE cp.amount_paise END),0) AS value FROM customer_payments cp JOIN orders o ON o.id=cp.order_id WHERE cp.is_reversed=0 AND o.is_deleted=0");
  const receivable = await numberQuery(source, "SELECT COALESCE(SUM(MAX(0,o.agreed_total_paise-COALESCE((SELECT SUM(CASE WHEN cp.payment_kind='REFUND' THEN -cp.amount_paise ELSE cp.amount_paise END) FROM customer_payments cp WHERE cp.order_id=o.id AND cp.is_reversed=0),0))),0) AS value FROM orders o WHERE o.is_deleted=0 AND o.status!='CANCELLED'");
  const material = await numberQuery(source, "SELECT COALESCE(SUM(total_cost_paise),0) AS value FROM material_movements WHERE movement_type IN ('CONSUMED','DAMAGED','LOST')");
  const orderExpenses = await numberQuery(source, 'SELECT COALESCE(SUM(amount_paise),0) AS value FROM expenses WHERE is_deleted=0 AND order_id IS NOT NULL');
  const overheadExpenses = await numberQuery(source, 'SELECT COALESCE(SUM(amount_paise),0) AS value FROM expenses WHERE is_deleted=0 AND order_id IS NULL');
  const attendance = await numberQuery(source, 'SELECT COALESCE(SUM(earned_paise),0) AS value FROM attendance');
  const assignments = await numberQuery(source, "SELECT COALESCE(SUM(agreed_rate_paise),0) AS value FROM karigar_assignments WHERE work_status!='CANCELLED' AND payment_type IN ('FIXED_PER_ORDER','CUSTOM')");
  const payout = await numberQuery(source, 'SELECT COALESCE(SUM(amount_paise),0) AS value FROM karigar_payments WHERE is_reversed=0');
  const totalExpenses = material + orderExpenses + overheadExpenses;
  const wages = attendance + assignments;
  return { totalRevenuePaise: revenue, amountReceivedPaise: received, pendingCustomerPaymentsPaise: receivable, materialConsumedCostPaise: material, orderExpensesPaise: orderExpenses, overheadExpensesPaise: overheadExpenses, totalExpensesPaise: totalExpenses, karigarSalaryEarnedPaise: wages, karigarSalaryPaidPaise: payout, karigarSalaryPendingPaise: Math.max(0, wages - payout), totalBusinessCostPaise: totalExpenses + wages, netProfitPaise: revenue - totalExpenses - wages };
}

async function inventoryValues(source: SnapshotSqliteClient, db: Db) {
  const sourceValues: Record<string, number> = {};
  const targetValues: Record<string, number> = {};
  const scalarQueries: Record<string, string> = {
    materialsAvailableQty: 'SELECT COALESCE(SUM(available_qty),0) AS value FROM materials',
    materialsIssuedQty: 'SELECT COALESCE(SUM(issued_qty),0) AS value FROM materials',
    equipmentTotalQty: 'SELECT COALESCE(SUM(total_qty),0) AS value FROM equipment',
    equipmentAvailableQty: 'SELECT COALESCE(SUM(available_qty),0) AS value FROM equipment',
    equipmentIssuedQty: 'SELECT COALESCE(SUM(issued_qty),0) AS value FROM equipment',
    equipmentDamagedQty: 'SELECT COALESCE(SUM(damaged_qty),0) AS value FROM equipment',
    equipmentLostQty: 'SELECT COALESCE(SUM(lost_qty),0) AS value FROM equipment',
  };
  for (const [key, sql] of Object.entries(scalarQueries)) sourceValues[key] = await numberQuery(source, sql);
  const targets: Array<[string, string, string]> = [
    ['materialsAvailableQty', 'materials', 'available_qty'], ['materialsIssuedQty', 'materials', 'issued_qty'],
    ['equipmentTotalQty', 'equipment', 'total_qty'], ['equipmentAvailableQty', 'equipment', 'available_qty'],
    ['equipmentIssuedQty', 'equipment', 'issued_qty'], ['equipmentDamagedQty', 'equipment', 'damaged_qty'], ['equipmentLostQty', 'equipment', 'lost_qty'],
  ];
  for (const [key, collection, field] of targets) targetValues[key] = await mongoSum(db, collection, field);
  const comparison = compareNumericTotals(sourceValues, targetValues);
  return { ...comparison, source: sourceValues, target: targetValues };
}

export async function reconcileSqliteAndMongo(
  source: SnapshotSqliteClient,
  db: Db,
  snapshotSha256: string,
  batchSize = MIGRATION_BATCH_SIZE,
): Promise<MongoReconciliationReport> {
  const collections: Record<string, CollectionReconciliation> = {};
  const errors: string[] = [];
  let foreignKeyViolations = 0;
  try {
    const fk = await source.execute('PRAGMA foreign_key_check');
    foreignKeyViolations = fk.rows.length;
  } catch { errors.push('SQLite foreign key validation could not be completed.'); }

  for (const mapping of SQLITE_TO_MONGO_MAP) {
    const target = db.collection<MongoMigrationDocument>(mapping.targetCollection);
    const actualCount = await target.countDocuments({});
    if (mapping.policy === 'invalidate-sessions') {
      collections[mapping.targetCollection] = { expectedCount: 0, actualCount, matchingDocuments: 0, missingIds: [], mismatchedIds: [], extraCount: actualCount, status: actualCount === 0 ? 'INVALIDATED' : 'FAIL' };
      continue;
    }
    if (mapping.policy === 'empty-new-collection') {
      collections[mapping.targetCollection] = { expectedCount: 0, actualCount, matchingDocuments: 0, missingIds: [], mismatchedIds: [], extraCount: actualCount, status: actualCount === 0 ? 'NEW_EMPTY' : 'FAIL' };
      continue;
    }

    const countRows = await source.execute(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(mapping.sourceTable ?? '')}`);
    const expectedCount = Number(countRows.rows[0]?.count ?? 0);
    const missingIds: string[] = [];
    const mismatchedIds: string[] = [];
    let matchingDocuments = 0;
    let after: string | undefined;
    while (true) {
      const table = quoteIdentifier(mapping.sourceTable ?? '');
      const key = quoteIdentifier(mapping.primaryKey ?? '');
      const rows = after === undefined
        ? await source.execute(`SELECT * FROM ${table} ORDER BY ${key} LIMIT ${Math.max(1, Math.floor(batchSize))}`)
        : await source.execute(`SELECT * FROM ${table} WHERE ${key} > ? ORDER BY ${key} LIMIT ${Math.max(1, Math.floor(batchSize))}`, [after]);
      if (!rows.rows.length) break;
      const expected = rows.rows.map(row => toMongoMigrationDocument(rowRecord(row), mapping));
      const ids = expected.map(document => document._id);
      const actualRows = await target.find({ _id: { $in: ids } }).toArray();
      const comparison = compareMigrationDocuments(expected, actualRows);
      missingIds.push(...comparison.missingIds); mismatchedIds.push(...comparison.mismatchedIds); matchingDocuments += comparison.matchingDocuments;
      const final = rows.rows[rows.rows.length - 1];
      const value = final[mapping.primaryKey ?? ''];
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') { errors.push(`${mapping.targetCollection} source cursor key is invalid.`); break; }
      after = String(value);
    }
    const extraCount = Math.max(0, actualCount - expectedCount);
    const status = actualCount === expectedCount && missingIds.length === 0 && mismatchedIds.length === 0 && extraCount === 0 ? 'PASS' : 'FAIL';
    collections[mapping.targetCollection] = { expectedCount, actualCount, matchingDocuments, missingIds: missingIds.slice(0, 100), mismatchedIds: mismatchedIds.slice(0, 100), extraCount, status };
  }

  const sourcePaise = await sourceFinancials(source);
  const store: MongoDomainStore = {
    database: () => db,
    transaction: async () => { throw new Error('Read-only reconciliation store does not allow transactions.'); },
  };
  const targetPaise = await getMongoBusinessFinancialSummary(null, null, store);
  const targetFinancialPaise: Record<string, number> = {
    totalRevenuePaise: targetPaise.totalRevenuePaise, amountReceivedPaise: targetPaise.amountReceivedPaise,
    pendingCustomerPaymentsPaise: targetPaise.pendingCustomerPaymentsPaise, materialConsumedCostPaise: targetPaise.materialConsumedCostPaise,
    orderExpensesPaise: targetPaise.orderExpensesPaise, overheadExpensesPaise: targetPaise.overheadExpensesPaise,
    totalExpensesPaise: targetPaise.totalExpensesPaise, karigarSalaryEarnedPaise: targetPaise.karigarSalaryEarnedPaise,
    karigarSalaryPaidPaise: targetPaise.karigarSalaryPaidPaise, karigarSalaryPendingPaise: targetPaise.karigarSalaryPendingPaise,
    totalBusinessCostPaise: targetPaise.totalBusinessCostPaise, netProfitPaise: targetPaise.netProfitPaise,
  };
  const financialComparison = compareNumericTotals(sourcePaise, targetFinancialPaise);
  const financials = { ...financialComparison, sourcePaise, targetPaise: targetFinancialPaise };
  const inventory = await inventoryValues(source, db);
  const status = errors.length === 0 && foreignKeyViolations === 0 && financials.status === 'PASS' && inventory.status === 'PASS' && Object.values(collections).every(row => row.status !== 'FAIL') ? 'PASS' : 'FAILED';
  return { formatVersion: 1, createdAt: new Date().toISOString(), status, snapshotSha256, collections, foreignKeyViolations, financials, inventory, errors };
}

export function reconciliationReportMarkdown(report: MongoReconciliationReport): string {
  const lines = ['# SQLite to MongoDB Reconciliation', '', `- Status: **${report.status}**`, `- Created: ${report.createdAt}`, `- Snapshot SHA-256: ${report.snapshotSha256}`, `- SQLite foreign key violations: ${report.foreignKeyViolations}`, '', '| Collection | Source | Target | Matching docs | Missing | Mismatched | Extra | Status |', '| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |'];
  for (const [name, row] of Object.entries(report.collections)) lines.push(`| ${name} | ${row.expectedCount} | ${row.actualCount} | ${row.matchingDocuments} | ${row.missingIds.length} | ${row.mismatchedIds.length} | ${row.extraCount} | ${row.status} |`);
  lines.push('', '## Financial reconciliation', '', `Status: **${report.financials.status}**`, '', '| Metric | SQLite paise | MongoDB paise |', '| --- | ---: | ---: |');
  for (const [key, value] of Object.entries(report.financials.sourcePaise)) lines.push(`| ${key} | ${value} | ${report.financials.targetPaise[key] ?? 'missing'} |`);
  lines.push('', '## Inventory reconciliation', '', `Status: **${report.inventory.status}**`, '', '| Metric | SQLite | MongoDB |', '| --- | ---: | ---: |');
  for (const [key, value] of Object.entries(report.inventory.source)) lines.push(`| ${key} | ${value} | ${report.inventory.target[key] ?? 'missing'} |`);
  if (report.errors.length) lines.push('', '## Errors', '', ...report.errors.map(error => `- ${error}`));
  return `${lines.join('\n')}\n`;
}
