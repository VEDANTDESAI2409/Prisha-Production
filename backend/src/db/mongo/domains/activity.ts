import type { Filter } from 'mongodb';
import { z } from 'zod';
import { defaultMongoDomainStore, toApiDocument, type MongoDomainStore } from './common';
import type { ActivityLogDocument } from './models';

export async function listMongoActivity(options: { entityType?: string; entityId?: string; adminId?: string; page?: number; limit?: number } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const filter: Filter<ActivityLogDocument> = {};
  if (options.entityType) filter.entity_type = options.entityType;
  if (options.entityId) filter.entity_id = options.entityId;
  if (options.adminId) filter.admin_id = options.adminId;
  const page = Math.max(1, Math.trunc(options.page ?? 1));
  const limit = Math.min(200, Math.max(1, Math.trunc(options.limit ?? 50)));
  const collection = store.database().collection<ActivityLogDocument>('activity_logs');
  const [total, rows] = await Promise.all([
    collection.countDocuments(filter),
    collection.find(filter).sort({ created_at: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  return { activityLogs: rows.map(row => ({ ...toApiDocument(row), metadata: row.metadata_json ? z.record(z.string(), z.unknown()).parse(JSON.parse(row.metadata_json)) : null })), pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
}
