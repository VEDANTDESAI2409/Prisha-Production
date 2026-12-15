import type { ClientSession, Document, TransactionOptions } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { mongoConnection, type MongoDatabaseHandle } from '../connection';
import { MongoInfrastructureError, normalizeMongoError } from '../errors';
import { formatDateIST, nowISO } from '../../../utils/dates';

export type DomainTransaction = <T>(
  operation: (session: ClientSession) => Promise<T>,
  options?: TransactionOptions
) => Promise<T | undefined>;

export interface MongoDomainStore {
  database(): MongoDatabaseHandle;
  transaction: DomainTransaction;
}

export const defaultMongoDomainStore: MongoDomainStore = {
  database: () => mongoConnection.getDatabase(),
  transaction: (operation, options) => mongoConnection.withTransaction(operation, options),
};

export class MongoDomainError extends Error {
  constructor(message: string, readonly statusCode = 400, readonly kind: 'validation' | 'duplicate' | 'not_found' | 'conflict' = 'validation') {
    super(message);
    this.name = 'MongoDomainError';
  }
}

export function normalizeDomainWriteError(error: unknown): never {
  if (error instanceof MongoDomainError) throw error;
  const normalized = normalizeMongoError(error);
  if (normalized.kind === 'duplicate') {
    throw new MongoDomainError('A record with one of these values already exists.', 409, 'duplicate');
  }
  if (normalized.kind === 'conflict') {
    throw new MongoDomainError(normalized.message, 409, 'conflict');
  }
  throw normalized;
}

export async function runDomainTransaction<T>(
  store: MongoDomainStore,
  operation: (session: ClientSession) => Promise<T>,
  options?: TransactionOptions
): Promise<T> {
  try {
    const result = await store.transaction(operation, options);
    if (result === undefined) {
      throw new MongoInfrastructureError('MongoDB transaction completed without a result.');
    }
    return result;
  } catch (error) {
    if (error instanceof MongoDomainError) throw error;
    normalizeDomainWriteError(error);
  }
}

export function toApiDocument<T extends { _id: string }>(document: T): Omit<T, '_id'> & { id: string } {
  const { _id, ...fields } = document;
  return { ...fields, id: _id };
}

export function newMongoId(): string {
  return randomUUID();
}

export function cleanOptional<T>(value: T | null | undefined): T | null {
  return value === undefined || value === null ? null : value;
}

export function escapedSearch(value: string): RegExp {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

export async function nextMongoSequentialCode(
  store: MongoDomainStore,
  counterKey: string,
  prefix: string,
  padLength = 4,
  session?: ClientSession
): Promise<string> {
  const counters = store.database().collection<CounterDocument>('code_counters');
  const counter = await counters.findOneAndUpdate(
    { _id: counterKey },
    { $inc: { next_seq: 1 } },
    { upsert: true, returnDocument: 'after', session }
  );
  if (!counter) throw new MongoInfrastructureError('MongoDB counter allocation returned no record.');
  return `${prefix}-${String(counter.next_seq).padStart(padLength, '0')}`;
}

export async function nextMongoOrderCode(store: MongoDomainStore, session?: ClientSession): Promise<string> {
  const year = formatDateIST().slice(0, 4);
  return nextMongoSequentialCode(store, `ORD-${year}`, `ORD-${year}`, 4, session);
}

export async function writeMongoActivity(
  store: MongoDomainStore,
  params: {
    adminId?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    summary: string;
    metadata?: Record<string, unknown>;
    ipAddress?: string | null;
  },
  session?: ClientSession
): Promise<void> {
  const collection = store.database().collection<ActivityLogDocument>('activity_logs');
  await collection.insertOne({
    _id: newMongoId(),
    admin_id: params.adminId ?? null,
    action: params.action,
    entity_type: params.entityType,
    entity_id: params.entityId ?? null,
    summary: params.summary,
    metadata_json: params.metadata ? JSON.stringify(params.metadata) : null,
    ip_address: params.ipAddress ?? null,
    created_at: nowISO(),
  }, { session });
}

interface CounterDocument extends Document {
  _id: string;
  next_seq: number;
}

interface ActivityLogDocument extends Document {
  _id: string;
  admin_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  summary: string;
  metadata_json: string | null;
  ip_address: string | null;
  created_at: string;
}
