import type { Document } from 'mongodb';
import type { MongoConnectionConfig } from '../config';
import { closeMongo, connectMongo, mongoConnection } from '../connection';
import { initializeMongoIndexes } from '../indexes';
import { MONGO_COLLECTIONS } from '../collections';
import { defaultMongoDomainStore, MongoDomainError, type MongoDomainStore } from './common';

export async function initializeMongoServices(config: MongoConnectionConfig) {
  const database = await connectMongo(config);
  try { await initializeMongoIndexes(database); }
  catch (error) { await closeMongo(); throw error; }
  return { connected: true, indexedCollections: MONGO_COLLECTIONS.length };
}

export async function closeMongoServices() { await closeMongo(); return { closed: true }; }

export async function getMongoSystemHealth(store: MongoDomainStore = defaultMongoDomainStore) {
  const health = await mongoConnection.checkHealth();
  if (!health.ok) return { status: 'degraded' as const, database: { ok: false, latencyMs: health.latencyMs, driver: health.driver, error: health.error }, registeredCollections: MONGO_COLLECTIONS.length };
  const database = store.database();
  const ping = await database.command({ ping: 1 });
  return { status: 'healthy' as const, database: { ok: true, latencyMs: health.latencyMs, driver: health.driver, ping: ping.ok === 1 }, registeredCollections: MONGO_COLLECTIONS.length };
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
