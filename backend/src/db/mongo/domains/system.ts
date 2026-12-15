import type { Document } from 'mongodb';
import type { MongoConnectionConfig } from '../config';
import { closeMongo, connectMongo, mongoConnection, type MongoClientFactory } from '../connection';
import { checkGridFSHealth, initializeMongoGridFS } from '../gridfs';
import { initializeMongoIndexes } from '../indexes';
import { MONGO_COLLECTIONS } from '../collections';
import { defaultMongoDomainStore, MongoDomainError, type MongoDomainStore } from './common';

export async function initializeMongoServices(config: MongoConnectionConfig, clientFactoryOverride?: MongoClientFactory) {
  const database = await connectMongo(config, clientFactoryOverride);
  try {
    await initializeMongoIndexes(database);
    await initializeMongoGridFS(database);
  } catch (error) {
    await closeMongo();
    throw error;
  }
  return { connected: true, indexedCollections: MONGO_COLLECTIONS.length };
}

export async function closeMongoServices() { await closeMongo(); return { closed: true }; }

export async function getMongoSystemHealth(store: MongoDomainStore = defaultMongoDomainStore) {
  const health = await mongoConnection.checkHealth();
  if (!health.ok) return { status: 'degraded' as const, database: { ok: false, latencyMs: health.latencyMs, driver: health.driver, error: health.error }, gridfs: { ok: false, bucketName: 'prisha_files' }, registeredCollections: MONGO_COLLECTIONS.length };
  const database = store.database();
  const [ping, gridfs] = await Promise.all([
    database.command({ ping: 1 }),
    checkGridFSHealth(database),
  ]);
  return { status: 'healthy' as const, database: { ok: true, latencyMs: health.latencyMs, driver: health.driver, ping: ping.ok === 1 }, gridfs, registeredCollections: MONGO_COLLECTIONS.length };
}

export async function getMongoOperationalDiagnostics(store: MongoDomainStore = defaultMongoDomainStore) {
  const health = await getMongoSystemHealth(store);
  if (health.status !== 'healthy') return { ...health, collectionCounts: null, migrationRecords: null };
  const counts: Record<string, number> = {};
  for (const name of MONGO_COLLECTIONS) counts[name] = await store.database().collection<Document>(name).estimatedDocumentCount();
  const migrationRecords = await store.database().collection<Document>('schema_migrations').find({}, { projection: { _id: 1, version: 1, name: 1, applied_at: 1 } }).sort({ version: 1 }).limit(100).toArray();
  return { ...health, collectionCounts: counts, migrationRecords };
}

export async function getMongoMigrationRecords(store: MongoDomainStore = defaultMongoDomainStore) {
  return store.database().collection<Document>('schema_migrations').find({}, { projection: { _id: 1, version: 1, name: 1, checksum: 1, applied_at: 1 } }).sort({ version: 1 }).toArray();
}

export function mongoSafeOperationalError(error: unknown): MongoDomainError {
  void error;
  return new MongoDomainError('MongoDB operation failed. Check server logs for the correlation id.', 503, 'conflict');
}
