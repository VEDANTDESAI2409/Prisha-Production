export interface MigrationCollectionMap {
  sourceTable: string | null;
  targetCollection: string;
  primaryKey: string | null;
  includePrimaryKey?: boolean;
  policy: 'copy' | 'empty-new-collection' | 'invalidate-sessions';
  sensitive?: boolean;
  dependsOn: readonly string[];
}

/** Import order follows SQLite foreign-key dependencies. IDs remain strings. */
export const SQLITE_TO_MONGO_MAP: readonly MigrationCollectionMap[] = [
  { sourceTable: 'admins', targetCollection: 'admins', primaryKey: 'id', policy: 'copy', sensitive: true, dependsOn: [] },
  { sourceTable: 'admin_sessions', targetCollection: 'admin_sessions', primaryKey: 'id', policy: 'invalidate-sessions', sensitive: true, dependsOn: ['admins'] },
  { sourceTable: 'business_settings', targetCollection: 'business_settings', primaryKey: 'id', policy: 'copy', dependsOn: [] },
  { sourceTable: 'code_counters', targetCollection: 'code_counters', primaryKey: 'key', policy: 'copy', dependsOn: [] },
  { sourceTable: 'customers', targetCollection: 'customers', primaryKey: 'id', policy: 'copy', dependsOn: [] },
  { sourceTable: 'orders', targetCollection: 'orders', primaryKey: 'id', policy: 'copy', dependsOn: ['customers'] },
  { sourceTable: 'order_items', targetCollection: 'order_items', primaryKey: 'id', policy: 'copy', dependsOn: ['orders'] },
  { sourceTable: 'order_status_history', targetCollection: 'order_status_history', primaryKey: 'id', policy: 'copy', sensitive: true, dependsOn: ['orders', 'admins'] },
  { sourceTable: 'order_attachments', targetCollection: 'order_attachments', primaryKey: 'id', policy: 'copy', sensitive: true, dependsOn: ['orders', 'admins'] },
  { sourceTable: 'karigars', targetCollection: 'karigars', primaryKey: 'id', policy: 'copy', dependsOn: [] },
  { sourceTable: 'karigar_assignments', targetCollection: 'karigar_assignments', primaryKey: 'id', policy: 'copy', dependsOn: ['orders', 'karigars'] },
  { sourceTable: 'work_tasks', targetCollection: 'work_tasks', primaryKey: 'id', policy: 'copy', dependsOn: ['orders', 'karigars', 'karigar_assignments'] },
  { sourceTable: 'attendance', targetCollection: 'attendance', primaryKey: 'id', policy: 'copy', sensitive: true, dependsOn: ['karigars', 'orders', 'admins'] },
  { sourceTable: 'materials', targetCollection: 'materials', primaryKey: 'id', policy: 'copy', dependsOn: [] },
  { sourceTable: 'material_movements', targetCollection: 'material_movements', primaryKey: 'id', policy: 'copy', sensitive: true, dependsOn: ['materials', 'orders', 'admins'] },
  { sourceTable: 'equipment_categories', targetCollection: 'equipment_categories', primaryKey: 'id', policy: 'copy', dependsOn: [] },
  { sourceTable: 'equipment', targetCollection: 'equipment', primaryKey: 'id', policy: 'copy', dependsOn: ['equipment_categories'] },
  { sourceTable: 'equipment_movements', targetCollection: 'equipment_movements', primaryKey: 'id', policy: 'copy', sensitive: true, dependsOn: ['equipment', 'orders', 'admins'] },
  { sourceTable: 'expenses', targetCollection: 'expenses', primaryKey: 'id', policy: 'copy', sensitive: true, dependsOn: ['orders', 'admins'] },
  { sourceTable: 'expense_audit_logs', targetCollection: 'expense_audit_logs', primaryKey: 'id', policy: 'copy', sensitive: true, dependsOn: ['expenses', 'admins'] },
  { sourceTable: 'customer_payments', targetCollection: 'customer_payments', primaryKey: 'id', policy: 'copy', sensitive: true, dependsOn: ['orders', 'customers', 'admins'] },
  { sourceTable: 'karigar_payments', targetCollection: 'karigar_payments', primaryKey: 'id', policy: 'copy', sensitive: true, dependsOn: ['karigars', 'orders', 'admins'] },
  { sourceTable: 'calendar_events', targetCollection: 'calendar_events', primaryKey: 'id', policy: 'copy', sensitive: true, dependsOn: ['orders', 'karigars', 'admins'] },
  { sourceTable: 'notifications', targetCollection: 'notifications', primaryKey: 'id', policy: 'copy', dependsOn: [] },
  { sourceTable: 'fcm_device_tokens', targetCollection: 'fcm_device_tokens', primaryKey: 'id', policy: 'copy', sensitive: true, dependsOn: ['admins'] },
  { sourceTable: null, targetCollection: 'notification_outbox', primaryKey: null, policy: 'empty-new-collection', sensitive: true, dependsOn: ['notifications', 'fcm_device_tokens'] },
  { sourceTable: null, targetCollection: 'scheduled_reminders', primaryKey: null, policy: 'empty-new-collection', dependsOn: ['notifications'] },
  { sourceTable: 'activity_logs', targetCollection: 'activity_logs', primaryKey: 'id', policy: 'copy', sensitive: true, dependsOn: ['admins'] },
  { sourceTable: 'schema_migrations', targetCollection: 'schema_migrations', primaryKey: 'version', includePrimaryKey: true, policy: 'copy', dependsOn: [] },
] as const;

export const MIGRATION_BATCH_SIZE = 250;

export function toMongoMigrationDocument(row: Record<string, unknown>, mapping: MigrationCollectionMap): MongoMigrationDocument {
  if (!mapping.primaryKey) throw new Error(`Collection ${mapping.targetCollection} has no SQLite source key.`);
  const key = row[mapping.primaryKey];
  if (typeof key !== 'string' && typeof key !== 'number' && typeof key !== 'bigint') {
    throw new Error(`A source row in ${mapping.sourceTable ?? mapping.targetCollection} has no supported primary key.`);
  }
  const document: MongoMigrationDocument = { _id: String(key) };
  for (const [field, value] of Object.entries(row)) {
    if (field === mapping.primaryKey && !mapping.includePrimaryKey) continue;
    document[field] = value;
  }
  return document;
}
import type { Document } from 'mongodb';

export interface MongoMigrationDocument extends Document { _id: string }
