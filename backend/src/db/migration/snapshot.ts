import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createClient, type InArgs } from '@libsql/client';
import { SQLITE_TO_MONGO_MAP } from './mapping';

export interface MigrationSnapshotManifest {
  formatVersion: 1;
  createdAt: string;
  sourceFileName: string;
  snapshotFileName: string;
  snapshotSha256: string;
  sqliteIntegrity: 'ok';
  sourceCounts: Record<string, number>;
  invalidatedSessionCount: number;
  unsupportedPendingNotificationCount: number;
  unsupportedPendingNotificationIds: string[];
  unsupportedLegacyRecords: Array<{ table: string; column: string; count: number; sampleIds: string[]; reason: string }>;
  newMongoCollections: string[];
}

export interface SnapshotSqliteClient {
  execute(sql: string, args?: InArgs): Promise<{ rows: Record<string, unknown>[] }>;
  close(): Promise<void>;
}

export type SnapshotClientFactory = (url: string) => SnapshotSqliteClient;
const defaultClientFactory: SnapshotClientFactory = url => {
  const client = createClient({ url });
  return { execute: (sql, args) => args === undefined ? client.execute(sql) : client.execute({ sql, args }), close: async () => { await Promise.resolve(client.close()); } };
};

function localSqlitePath(url: string): string {
  if (!url.startsWith('file:')) throw new Error('Migration snapshots require a local file: SQLite database.');
  const filename = decodeURIComponent(url.slice('file:'.length).split('?')[0]);
  if (!filename || filename === ':memory:') throw new Error('A persistent local SQLite source file is required.');
  return path.resolve(filename);
}

function sqlString(value: string): string { return `'${value.replace(/'/g, "''")}'`; }

async function sha256File(filename: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filename);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return hash.digest('hex');
}

function rowValue(row: Record<string, unknown>, key: string): unknown { return row[key]; }
function quoteIdentifier(value: string): string { return `"${value.replace(/"/g, '""')}"`; }

async function auditLegacyValues(snapshot: SnapshotSqliteClient, table: string, primaryKey: string): Promise<Array<{ table: string; column: string; count: number; sampleIds: string[]; reason: string }>> {
  const result: Array<{ table: string; column: string; count: number; sampleIds: string[]; reason: string }> = [];
  const tableName = quoteIdentifier(table); const key = quoteIdentifier(primaryKey);
  const columns = await snapshot.execute(`PRAGMA table_info(${tableName})`);
  for (const info of columns.rows) {
    const name = String(info.name ?? ''); const declaredType = String(info.type ?? '').toUpperCase();
    if (!name) continue;
    const column = quoteIdentifier(name);
    let allowedTypes: string[] | null = null;
    if (declaredType.includes('INT')) allowedTypes = ['integer'];
    else if (declaredType.includes('CHAR') || declaredType.includes('CLOB') || declaredType.includes('TEXT')) allowedTypes = ['text'];
    else if (declaredType.includes('REAL') || declaredType.includes('FLOA') || declaredType.includes('DOUB')) allowedTypes = ['integer', 'real'];
    else if (declaredType.includes('BLOB')) allowedTypes = [];
    if (allowedTypes) {
      const nullAllowed = Number(info.notnull ?? 0) === 0 && Number(info.pk ?? 0) === 0;
      const permitted = allowedTypes.map(type => `'${type}'`).join(', ');
      const condition = declaredType.includes('BLOB') ? `typeof(${column}) = 'blob'` : `typeof(${column}) NOT IN (${permitted}${nullAllowed ? ", 'null'" : ''})`;
      const count = await snapshot.execute(`SELECT COUNT(*) AS count FROM ${tableName} WHERE ${condition}`);
      const actualCount = Number(count.rows[0]?.count ?? 0);
      if (actualCount) {
        const samples = await snapshot.execute(`SELECT CAST(${key} AS TEXT) AS id, typeof(${column}) AS actual_type FROM ${tableName} WHERE ${condition} LIMIT 100`);
        result.push({ table, column: name, count: actualCount, sampleIds: samples.rows.map(row => String(row.id)), reason: `Declared ${declaredType}, found an incompatible SQLite storage type.` });
      }
    }
    if (/_json$|previous_json$|new_json$/.test(name)) {
      let after: string | undefined; let invalidCount = 0; const sampleIds: string[] = [];
      while (true) {
        const batch = after === undefined
          ? await snapshot.execute(`SELECT CAST(${key} AS TEXT) AS id, ${column} AS value FROM ${tableName} WHERE ${column} IS NOT NULL ORDER BY ${key} LIMIT 500`)
          : await snapshot.execute(`SELECT CAST(${key} AS TEXT) AS id, ${column} AS value FROM ${tableName} WHERE ${key} > ? AND ${column} IS NOT NULL ORDER BY ${key} LIMIT 500`, [after]);
        if (!batch.rows.length) break;
        for (const row of batch.rows) {
          let valid = false;
          try { if (typeof row.value === 'string') { JSON.parse(row.value); valid = true; } } catch { valid = false; }
          if (!valid) { invalidCount += 1; if (sampleIds.length < 100) sampleIds.push(String(row.id)); }
        }
        const finalId = batch.rows[batch.rows.length - 1]?.id;
        if (finalId === undefined) break;
        after = String(finalId);
      }
      if (invalidCount) result.push({ table, column: name, count: invalidCount, sampleIds, reason: 'JSON text is malformed and can break the corresponding application reader.' });
    }
  }
  return result;
}

/** VACUUM INTO creates a transactionally consistent SQLite snapshot and includes committed WAL data. */
export async function createSqliteMigrationSnapshot(
  sourceUrl: string,
  snapshotPath: string,
  clientFactory: SnapshotClientFactory = defaultClientFactory,
): Promise<MigrationSnapshotManifest> {
  const sourcePath = localSqlitePath(sourceUrl);
  const targetPath = path.resolve(snapshotPath);
  if (sourcePath.toLowerCase() === targetPath.toLowerCase()) throw new Error('Snapshot destination must differ from the source database.');
  if (!existsSync(sourcePath)) throw new Error('Configured source SQLite file does not exist.');
  if (existsSync(targetPath)) throw new Error('Snapshot destination already exists; choose a new output path.');
  mkdirSync(path.dirname(targetPath), { recursive: true });

  const source = clientFactory(sourceUrl);
  let snapshot: SnapshotSqliteClient | undefined;
  try {
    await source.execute(`VACUUM INTO ${sqlString(targetPath)}`);
    snapshot = clientFactory(`file:${targetPath}`);
    const integrity = await snapshot.execute('PRAGMA integrity_check');
    if (!integrity.rows[0] || rowValue(integrity.rows[0], 'integrity_check') !== 'ok') throw new Error('SQLite snapshot failed PRAGMA integrity_check.');

    const sourceCounts: Record<string, number> = {};
    let unsupportedPendingNotificationCount = 0;
    let unsupportedPendingNotificationIds: string[] = [];
    const unsupportedLegacyRecords: MigrationSnapshotManifest['unsupportedLegacyRecords'] = [];
    for (const mapping of SQLITE_TO_MONGO_MAP) {
      if (!mapping.sourceTable) continue;
      const table = mapping.sourceTable;
      const countResult = await snapshot.execute(`SELECT COUNT(*) AS count FROM "${table}"`);
      sourceCounts[table] = Number(countResult.rows[0]?.count ?? 0);
      if (table === 'notifications') {
        const count = await snapshot.execute("SELECT COUNT(*) AS count FROM notifications WHERE delivery_status IN ('PENDING', 'PROCESSING')");
        unsupportedPendingNotificationCount = Number(count.rows[0]?.count ?? 0);
        const pending = await snapshot.execute("SELECT id FROM notifications WHERE delivery_status IN ('PENDING', 'PROCESSING') ORDER BY id LIMIT 100");
        unsupportedPendingNotificationIds = pending.rows.map(row => String(rowValue(row, 'id')));
      }
      if (mapping.primaryKey && mapping.policy === 'copy') unsupportedLegacyRecords.push(...await auditLegacyValues(snapshot, table, mapping.primaryKey));
    }
    const sessionCount = sourceCounts.admin_sessions ?? 0;
    delete sourceCounts.admin_sessions;
    return {
      formatVersion: 1,
      createdAt: new Date().toISOString(),
      sourceFileName: path.basename(sourcePath),
      snapshotFileName: path.basename(targetPath),
      snapshotSha256: await sha256File(targetPath),
      sqliteIntegrity: 'ok',
      sourceCounts,
      invalidatedSessionCount: sessionCount,
      unsupportedPendingNotificationCount,
      unsupportedPendingNotificationIds,
      unsupportedLegacyRecords,
      newMongoCollections: SQLITE_TO_MONGO_MAP.filter(item => item.policy === 'empty-new-collection').map(item => item.targetCollection),
    };
  } finally {
    await snapshot?.close();
    await source.close();
  }
}

export async function openMigrationSnapshot(snapshotPath: string, clientFactory: SnapshotClientFactory = defaultClientFactory): Promise<SnapshotSqliteClient> {
  const targetPath = path.resolve(snapshotPath);
  if (!existsSync(targetPath)) throw new Error('Migration snapshot file does not exist.');
  const client = clientFactory(`file:${targetPath}`);
  try {
    const integrity = await client.execute('PRAGMA integrity_check');
    if (!integrity.rows[0] || rowValue(integrity.rows[0], 'integrity_check') !== 'ok') throw new Error('SQLite snapshot failed PRAGMA integrity_check.');
    return client;
  } catch (error) {
    await client.close();
    throw error;
  }
}
