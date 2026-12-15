import { randomUUID } from 'node:crypto';
import type { Db, Document, IndexDescription, MongoClient } from 'mongodb';
import { MONGO_COLLECTIONS } from './collections';
import { GRIDFS_INDEX_PLANS, initializeMongoGridFS } from './gridfs';
import { INDEX_PLANS, initializeMongoIndexes } from './indexes';

interface ProbeDocument extends Document { _id: string; probe: boolean }

export interface MongoDeploymentValidation {
  formatVersion: 1;
  createdAt: string;
  status: 'PASS' | 'FAILED';
  server: { version: string | null; compatible: boolean; topology: string; transactionsSupported: boolean };
  connectivity: 'PASS' | 'FAIL';
  databaseAccess: 'PASS' | 'FAIL';
  indexCreationPermission: 'PASS' | 'FAIL' | 'NOT_PROBED';
  transactionProbe: 'PASS' | 'FAIL' | 'NOT_RUN';
  requiredCollections: { missing: string[]; present: string[] };
  missingIndexes: Array<{ collection: string; name: string }>;
  indexConflicts: Array<{ collection: string; name: string; reason: string }>;
  uniqueDataConflicts: Array<{ collection: string; name: string; duplicateGroups: number }>;
  indexInitialization: 'NOT_REQUESTED' | 'PASS' | 'FAIL';
  issues: string[];
}

function planKey(key: Document): string { return JSON.stringify(Object.entries(key).sort(([left], [right]) => left.localeCompare(right))); }
function expectedIndexMatches(actual: Document, expected: IndexDescription): boolean {
  return planKey(actual.key) === planKey(expected.key)
    && Boolean(actual.unique) === Boolean(expected.unique)
    && JSON.stringify(actual.partialFilterExpression ?? null) === JSON.stringify(expected.partialFilterExpression ?? null);
}
function versionAtLeast(version: string, majorRequired: number, minorRequired: number): boolean {
  const [majorText, minorText] = version.split('.');
  const major = Number(majorText); const minor = Number(minorText);
  return major > majorRequired || major === majorRequired && minor >= minorRequired;
}

async function detectDuplicateGroups(db: Db, collectionName: string, index: IndexDescription): Promise<number> {
  const key = Object.fromEntries(Object.keys(index.key).map(field => [field, `$${field}`]));
  const pipeline: Document[] = [];
  if (index.partialFilterExpression) pipeline.push({ $match: index.partialFilterExpression });
  pipeline.push({ $group: { _id: key, count: { $sum: 1 } } }, { $match: { count: { $gt: 1 } } }, { $count: 'duplicateGroups' });
  const rows = await db.collection(collectionName).aggregate<{ duplicateGroups: number }>(pipeline).toArray();
  return Number(rows[0]?.duplicateGroups ?? 0);
}

async function probeWritePermission(db: Db): Promise<boolean> {
  const name = `__prisha_index_probe_${randomUUID().replace(/-/g, '')}`;
  let created = false;
  let permitted = false;
  try {
    await db.createCollection(name); created = true;
    await db.collection<ProbeDocument>(name).createIndex({ probe_key: 1 }, { unique: true, name: 'uq_probe_key' });
    permitted = true;
  } catch { permitted = false; }
  if (created) {
    try { await db.collection(name).drop(); }
    catch { permitted = false; }
  }
  return permitted;
}

async function probeTransaction(client: MongoClient, db: Db): Promise<boolean> {
  const name = `__prisha_tx_probe_${randomUUID().replace(/-/g, '')}`;
  const recordId = randomUUID();
  let created = false;
  let transactionWorked = false;
  const session = client.startSession();
  try {
    await db.createCollection(name); created = true;
    await session.withTransaction(async active => {
      await db.collection<ProbeDocument>(name).insertOne({ _id: recordId, probe: true }, { session: active });
    });
    transactionWorked = await db.collection<ProbeDocument>(name).countDocuments({ _id: recordId }) === 1;
  } catch { transactionWorked = false; }
  let cleanupWorked = true;
  try { await session.endSession(); } catch { cleanupWorked = false; }
  if (created) {
    try { await db.collection(name).drop(); }
    catch { cleanupWorked = false; }
  }
  return transactionWorked && cleanupWorked;
}

export async function validateMongoDeployment(
  client: MongoClient,
  db: Db,
  options: { applyIndexes?: boolean; probeWritePermission?: boolean; probeTransactions?: boolean } = {},
): Promise<MongoDeploymentValidation> {
  const issues: string[] = [];
  let connectivity: MongoDeploymentValidation['connectivity'] = 'PASS';
  let databaseAccess: MongoDeploymentValidation['databaseAccess'] = 'PASS';
  let version: string | null = null;
  let topology = 'unknown';
  let transactionsSupported = false;
  try {
    await db.command({ ping: 1 });
    const [build, hello] = await Promise.all([db.admin().command({ buildInfo: 1 }), db.admin().command({ hello: 1 })]);
    version = typeof build.version === 'string' ? build.version : null;
    topology = typeof hello.msg === 'string' && hello.msg === 'isdbgrid' ? 'sharded cluster' : typeof hello.setName === 'string' ? 'replica set' : 'standalone';
    transactionsSupported = topology !== 'standalone' && version !== null && versionAtLeast(version, 4, 2);
    if (!version || !versionAtLeast(version, 4, 2)) issues.push('MongoDB server version must be 4.2 or newer for supported transaction deployment.');
    if (topology === 'standalone') issues.push('MongoDB must run as a replica set or supported sharded cluster.');
  } catch {
    connectivity = 'FAIL'; issues.push('MongoDB connectivity or server capability inspection failed.');
  }

  const missingIndexes: MongoDeploymentValidation['missingIndexes'] = [];
  const indexConflicts: MongoDeploymentValidation['indexConflicts'] = [];
  const uniqueDataConflicts: MongoDeploymentValidation['uniqueDataConflicts'] = [];
  let present: string[] = [];
  try {
    const collections = await db.listCollections({}, { nameOnly: true }).toArray();
    const names = new Set(collections.map(item => item.name));
    present = MONGO_COLLECTIONS.filter(name => names.has(name));
    for (const name of MONGO_COLLECTIONS) await db.collection(name).estimatedDocumentCount();

    const allIndexPlans = [...INDEX_PLANS, ...GRIDFS_INDEX_PLANS];
    for (const plan of allIndexPlans) {
      if (!names.has(plan.collection)) {
        for (const expected of plan.indexes) missingIndexes.push({ collection: plan.collection, name: expected.name ?? '<unnamed>' });
        continue;
      }
      const existing = await db.collection(plan.collection).listIndexes().toArray();
      const byName = new Map(existing.map(index => [index.name, index]));
      for (const expected of plan.indexes) {
        const currentByName = byName.get(expected.name);
        const current = currentByName ?? existing.find(index => expectedIndexMatches(index, expected));
        if (!current) missingIndexes.push({ collection: plan.collection, name: expected.name ?? '<unnamed>' });
        else if (!expectedIndexMatches(current, expected)) indexConflicts.push({ collection: plan.collection, name: expected.name ?? '<unnamed>', reason: 'Index key or uniqueness options differ.' });
        if (expected.unique) {
          const duplicateGroups = await detectDuplicateGroups(db, plan.collection, expected);
          if (duplicateGroups) uniqueDataConflicts.push({ collection: plan.collection, name: expected.name ?? '<unnamed>', duplicateGroups });
        }
      }
    }
  } catch {
    databaseAccess = 'FAIL'; issues.push('MongoDB collection read/list permissions could not be verified.');
  }

  let indexCreationPermission: MongoDeploymentValidation['indexCreationPermission'] = 'NOT_PROBED';
  if (options.probeWritePermission) {
    indexCreationPermission = await probeWritePermission(db) ? 'PASS' : 'FAIL';
    if (indexCreationPermission === 'FAIL') issues.push('Temporary index creation permission probe failed.');
  }
  let transactionProbe: MongoDeploymentValidation['transactionProbe'] = options.probeTransactions ? 'FAIL' : 'NOT_RUN';
  if (options.probeTransactions) {
    if (!transactionsSupported) issues.push('Transaction probe was not run because the detected topology does not support transactions.');
    else {
      transactionProbe = await probeTransaction(client, db) ? 'PASS' : 'FAIL';
      if (transactionProbe === 'FAIL') issues.push('Scratch-collection transaction probe failed.');
    }
  }

  let indexInitialization: MongoDeploymentValidation['indexInitialization'] = 'NOT_REQUESTED';
  if (options.applyIndexes) {
    if (indexConflicts.length || uniqueDataConflicts.length || connectivity === 'FAIL' || databaseAccess === 'FAIL') {
      indexInitialization = 'FAIL'; issues.push('Indexes were not initialized because conflicts or access failures were detected.');
    } else {
      try {
        const beforeInitialization = await db.listCollections({}, { nameOnly: true }).toArray();
        const existingNames = new Set(beforeInitialization.map(item => item.name));
        for (const name of MONGO_COLLECTIONS) if (!existingNames.has(name)) await db.createCollection(name);
        await initializeMongoIndexes(db);
        await initializeMongoGridFS(db);
        indexInitialization = 'PASS';
      }
      catch { indexInitialization = 'FAIL'; issues.push('Explicit index initialization failed; no index was dropped or replaced.'); }
    }
  }

  if (indexCreationPermission === 'NOT_PROBED') issues.push('Index creation permission has not been explicitly probed.');
  if (transactionProbe === 'NOT_RUN') issues.push('A real replica-set or sharded-cluster transaction probe remains required before cutover.');
  const remaining = await db.listCollections({}, { nameOnly: true }).toArray().catch(() => []);
  const remainingNames = new Set(remaining.map(item => item.name));
  const missingCollections = MONGO_COLLECTIONS.filter(name => !remainingNames.has(name));
  if (missingCollections.length) issues.push(`${missingCollections.length} required MongoDB collections are missing.`);
  if (options.applyIndexes) {
    missingIndexes.length = 0;
    for (const plan of [...INDEX_PLANS, ...GRIDFS_INDEX_PLANS]) {
      if (!remainingNames.has(plan.collection)) {
        for (const expected of plan.indexes) missingIndexes.push({ collection: plan.collection, name: expected.name ?? '<unnamed>' });
        continue;
      }
      const existing = await db.collection(plan.collection).listIndexes().toArray();
      for (const expected of plan.indexes) {
        const matched = existing.some(index => index.name === expected.name || expectedIndexMatches(index, expected));
        if (!matched) missingIndexes.push({ collection: plan.collection, name: expected.name ?? '<unnamed>' });
      }
    }
  }
  const status = connectivity === 'PASS' && databaseAccess === 'PASS' && transactionsSupported && transactionProbe === 'PASS'
    && indexCreationPermission === 'PASS' && indexConflicts.length === 0 && uniqueDataConflicts.length === 0
    && indexInitialization !== 'FAIL' && missingIndexes.length === 0 && missingCollections.length === 0 && issues.length === 0 ? 'PASS' : 'FAILED';
  return {
    formatVersion: 1, createdAt: new Date().toISOString(), status,
    server: { version, compatible: version !== null && versionAtLeast(version, 4, 2), topology, transactionsSupported },
    connectivity, databaseAccess, indexCreationPermission, transactionProbe,
    requiredCollections: { missing: missingCollections, present: MONGO_COLLECTIONS.filter(name => remainingNames.has(name)) },
    missingIndexes, indexConflicts, uniqueDataConflicts, indexInitialization, issues,
  };
}
