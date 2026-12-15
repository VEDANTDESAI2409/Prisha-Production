import type { Collection, Document, IndexDescription } from 'mongodb';
import { MONGO_COLLECTIONS, type MongoCollectionName } from './collections';
import { MongoInfrastructureError } from './errors';

export type IndexPlan = {
  collection: MongoCollectionName;
  indexes: IndexDescription[];
};

export const INDEX_PLANS: readonly IndexPlan[] = [
  { collection: 'admins', indexes: [
    { key: { username: 1 }, name: 'uq_admins_username', unique: true },
    { key: { email: 1 }, name: 'uq_admins_email', unique: true },
  ] },
  { collection: 'admin_sessions', indexes: [
    { key: { token_hash: 1 }, name: 'uq_admin_sessions_token_hash', unique: true },
    { key: { admin_id: 1, expires_at: 1, revoked_at: 1 }, name: 'idx_admin_sessions_admin_expiry' },
  ] },
  { collection: 'customers', indexes: [
    { key: { customer_code: 1 }, name: 'uq_customers_code', unique: true },
    { key: { primary_mobile: 1 }, name: 'uq_customers_active_mobile', unique: true, partialFilterExpression: { is_active: 1 } },
    { key: { full_name: 1 }, name: 'idx_customers_name' },
  ] },
  { collection: 'orders', indexes: [
    { key: { order_code: 1 }, name: 'uq_orders_code', unique: true },
    { key: { customer_id: 1 }, name: 'idx_orders_customer' },
    { key: { status: 1 }, name: 'idx_orders_status' },
    { key: { order_type: 1 }, name: 'idx_orders_type' },
    { key: { order_date: 1, due_date: 1 }, name: 'idx_orders_dates' },
    { key: { is_deleted: 1, status: 1, due_date: 1 }, name: 'idx_orders_active_status_due' },
  ] },
  { collection: 'order_items', indexes: [
    { key: { order_id: 1, sort_order: 1 }, name: 'idx_order_items_order_sort' },
  ] },
  { collection: 'order_status_history', indexes: [
    { key: { order_id: 1, created_at: 1 }, name: 'idx_order_history_order_created' },
  ] },
  { collection: 'order_attachments', indexes: [
    { key: { order_id: 1 }, name: 'idx_order_attachments_order' },
  ] },
  { collection: 'karigars', indexes: [
    { key: { karigar_code: 1 }, name: 'uq_karigars_code', unique: true },
    { key: { mobile: 1 }, name: 'uq_karigars_active_mobile', unique: true, partialFilterExpression: { is_active: 1 } },
    { key: { is_active: 1, full_name: 1 }, name: 'idx_karigars_active_name' },
  ] },
  { collection: 'karigar_assignments', indexes: [
    { key: { order_id: 1 }, name: 'idx_karigar_assign_order' },
    { key: { karigar_id: 1, work_status: 1 }, name: 'idx_karigar_assign_karigar_status' },
    { key: { karigar_id: 1, assigned_date: 1 }, name: 'idx_karigar_assign_karigar_date' },
  ] },
  { collection: 'work_tasks', indexes: [
    { key: { order_id: 1 }, name: 'idx_work_tasks_order' },
    { key: { karigar_id: 1 }, name: 'idx_work_tasks_karigar' },
    { key: { karigar_id: 1, start_date: 1, expected_completion_date: 1 }, name: 'idx_work_tasks_karigar_dates' },
    { key: { assignment_id: 1 }, name: 'idx_work_tasks_assignment' },
  ] },
  { collection: 'attendance', indexes: [
    { key: { karigar_id: 1, attendance_date: 1 }, name: 'uq_attendance_karigar_date', unique: true },
    { key: { attendance_date: 1 }, name: 'idx_attendance_date' },
    { key: { order_id: 1 }, name: 'idx_attendance_order' },
  ] },
  { collection: 'materials', indexes: [
    { key: { material_code: 1 }, name: 'uq_materials_code', unique: true },
    { key: { is_active: 1, name: 1 }, name: 'idx_materials_active_name' },
    { key: { is_active: 1, available_qty: 1, min_stock_level: 1 }, name: 'idx_materials_stock_alert' },
  ] },
  { collection: 'material_movements', indexes: [
    { key: { material_id: 1, movement_date: 1 }, name: 'idx_material_movements_material_date' },
    { key: { order_id: 1, movement_date: 1 }, name: 'idx_material_movements_order_date' },
  ] },
  { collection: 'equipment_categories', indexes: [
    { key: { name: 1 }, name: 'uq_equipment_categories_name', unique: true },
  ] },
  { collection: 'equipment', indexes: [
    { key: { equipment_code: 1 }, name: 'uq_equipment_code', unique: true },
    { key: { category_id: 1 }, name: 'idx_equipment_category' },
    { key: { is_active: 1, name: 1 }, name: 'idx_equipment_active_name' },
  ] },
  { collection: 'equipment_movements', indexes: [
    { key: { equipment_id: 1, movement_date: 1 }, name: 'idx_equipment_movements_equipment_date' },
    { key: { order_id: 1, movement_date: 1 }, name: 'idx_equipment_movements_order_date' },
  ] },
  { collection: 'expenses', indexes: [
    { key: { expense_code: 1 }, name: 'uq_expenses_code', unique: true },
    { key: { expense_date: 1, is_deleted: 1 }, name: 'idx_expenses_date_deleted' },
    { key: { order_id: 1, is_deleted: 1 }, name: 'idx_expenses_order_deleted' },
    { key: { category: 1, expense_date: -1 }, name: 'idx_expenses_category_date' },
    { key: { paid_to: 1, expense_date: -1 }, name: 'idx_expenses_paid_to_date' },
  ] },
  { collection: 'expense_audit_logs', indexes: [
    { key: { expense_id: 1, created_at: 1 }, name: 'idx_expense_audit_expense_created' },
  ] },
  { collection: 'customer_payments', indexes: [
    { key: { payment_code: 1 }, name: 'uq_customer_payments_code', unique: true },
    { key: { idempotency_key: 1 }, name: 'uq_customer_payments_idempotency', unique: true, partialFilterExpression: { idempotency_key: { $type: 'string' } } },
    { key: { order_id: 1, is_reversed: 1 }, name: 'idx_customer_payments_order_reversed' },
    { key: { customer_id: 1, payment_date: 1 }, name: 'idx_customer_payments_customer_date' },
    { key: { payment_date: 1 }, name: 'idx_customer_payments_date' },
    { key: { customer_id: 1, payment_date: -1, is_reversed: 1 }, name: 'idx_customer_payments_ledger' },
  ] },
  { collection: 'karigar_payments', indexes: [
    { key: { payout_code: 1 }, name: 'uq_karigar_payments_code', unique: true },
    { key: { idempotency_key: 1 }, name: 'uq_karigar_payments_idempotency', unique: true, partialFilterExpression: { idempotency_key: { $type: 'string' } } },
    { key: { karigar_id: 1, is_reversed: 1, payment_date: 1 }, name: 'idx_karigar_payments_karigar_date' },
    { key: { order_id: 1 }, name: 'idx_karigar_payments_order' },
    { key: { karigar_id: 1, payment_date: -1, is_reversed: 1 }, name: 'idx_karigar_payments_ledger' },
  ] },
  { collection: 'calendar_events', indexes: [
    { key: { karigar_id: 1, start_datetime: 1, end_datetime: 1 }, name: 'idx_calendar_karigar_range' },
    { key: { order_id: 1, start_datetime: 1 }, name: 'idx_calendar_order_start' },
    { key: { start_datetime: 1, end_datetime: 1 }, name: 'idx_calendar_range' },
  ] },
  { collection: 'notifications', indexes: [
    { key: { dedupe_key: 1 }, name: 'uq_notifications_dedupe', unique: true, partialFilterExpression: { dedupe_key: { $type: 'string' } } },
    { key: { is_read: 1, created_at: -1 }, name: 'idx_notifications_read_created' },
    { key: { delivery_status: 1, scheduled_for: 1 }, name: 'idx_notifications_delivery_schedule' },
  ] },
  { collection: 'fcm_device_tokens', indexes: [
    { key: { token: 1 }, name: 'uq_fcm_tokens_token', unique: true },
    { key: { admin_id: 1 }, name: 'idx_fcm_tokens_admin' },
  ] },
  { collection: 'notification_outbox', indexes: [
    { key: { delivery_id: 1 }, name: 'uq_notification_outbox_delivery_id', unique: true },
    { key: { status: 1, next_attempt_at: 1, lease_until: 1 }, name: 'idx_notification_outbox_claim' },
    { key: { notification_id: 1, status: 1 }, name: 'idx_notification_outbox_notification' },
  ] },
  { collection: 'scheduled_reminders', indexes: [
    { key: { reminder_key: 1 }, name: 'uq_scheduled_reminders_key', unique: true },
    { key: { status: 1, scheduled_for: 1, lease_until: 1 }, name: 'idx_scheduled_reminders_due' },
  ] },
  { collection: 'activity_logs', indexes: [
    { key: { created_at: -1 }, name: 'idx_activity_created_desc' },
    { key: { entity_type: 1, entity_id: 1, created_at: -1 }, name: 'idx_activity_entity_created' },
  ] },
  { collection: 'schema_migrations', indexes: [] },
];

export interface MongoIndexDatabase {
  collection(name: string): Pick<Collection<Document>, 'createIndexes'>;
}

export async function initializeMongoIndexes(db: MongoIndexDatabase): Promise<void> {
  const planned = new Map(INDEX_PLANS.map(plan => [plan.collection, plan.indexes]));

  try {
    for (const collectionName of MONGO_COLLECTIONS) {
      const indexes = planned.get(collectionName) || [];
      if (indexes.length > 0) {
        await db.collection(collectionName).createIndexes(indexes);
      }
    }
  } catch {
    throw new MongoInfrastructureError('MongoDB index initialization failed.', 'operation', 'index_init');
  }
}
