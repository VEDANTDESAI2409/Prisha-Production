import { z } from 'zod';
import type { ClientSession, Filter } from 'mongodb';
import { defaultMongoDomainStore, escapedSearch, MongoDomainError, newMongoId, nextMongoSequentialCode, normalizeDomainWriteError, runDomainTransaction, toApiDocument, writeMongoActivity, type MongoDomainStore } from './common';
import type { EquipmentCategoryDocument, EquipmentDocument, EquipmentMovementDocument, OrderDocument } from './models';

const categorySchema = z.object({
  name: z.string().trim().min(2).max(100), trackingMode: z.enum(['INDIVIDUAL', 'QUANTITY', 'HYBRID']),
  description: z.string().trim().max(400).optional().nullable(),
});

export const equipmentInputSchema = z.object({
  name: z.string().trim().min(2).max(140), categoryId: z.string().min(1),
  trackingMode: z.enum(['INDIVIDUAL', 'QUANTITY', 'HYBRID']), serialNumber: z.string().trim().max(80).optional().nullable(),
  totalQty: z.coerce.number().int().min(1).default(1),
  maintenanceStatus: z.enum(['GOOD', 'NEEDS_MAINTENANCE', 'IN_REPAIR', 'RETIRED']).default('GOOD'),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const equipmentMovementInputSchema = z.object({
  equipmentId: z.string().min(1), orderId: z.string().optional().nullable(),
  movementType: z.enum(['ISSUE', 'RETURN', 'MARK_DAMAGED', 'MARK_LOST', 'MAINTENANCE_OUT', 'MAINTENANCE_IN', 'ADD_STOCK']),
  quantity: z.coerce.number().int().positive(), conditionOnReturn: z.enum(['GOOD', 'MINOR_WEAR', 'DAMAGED', 'LOST']).optional().nullable(),
  personName: z.string().trim().min(1).max(120), movementDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().trim().max(500).optional().nullable(),
});

export type EquipmentMovementInput = z.infer<typeof equipmentMovementInputSchema> & { adminId?: string };

export async function listEquipmentCategories(store: MongoDomainStore = defaultMongoDomainStore) {
  const categories = await store.database().collection<EquipmentCategoryDocument>('equipment_categories').find({}).sort({ name: 1 }).toArray();
  return { categories: categories.map(toApiDocument) };
}

export async function getEquipmentCategory(categoryId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const category = await store.database().collection<EquipmentCategoryDocument>('equipment_categories').findOne({ _id: categoryId });
  if (!category) throw new MongoDomainError('Equipment category not found.', 404, 'not_found');
  return { category: toApiDocument(category) };
}

export async function createEquipmentCategory(input: unknown, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = categorySchema.parse(input);
  const category: EquipmentCategoryDocument = { _id: newMongoId(), name: body.name, tracking_mode: body.trackingMode, description: body.description || null, created_at: new Date().toISOString() };
  try {
    await store.database().collection<EquipmentCategoryDocument>('equipment_categories').insertOne(category);
    return { category: toApiDocument(category) };
  } catch (error) { normalizeDomainWriteError(error); }
}

export async function updateEquipmentCategory(categoryId: string, input: unknown, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = categorySchema.parse(input);
  const collection = store.database().collection<EquipmentCategoryDocument>('equipment_categories');
  const existing = await collection.findOne({ _id: categoryId });
  if (!existing) throw new MongoDomainError('Equipment category not found.', 404, 'not_found');
  const updated: EquipmentCategoryDocument = { ...existing, name: body.name, tracking_mode: body.trackingMode, description: body.description || null };
  try {
    await collection.replaceOne({ _id: categoryId }, updated);
    return { category: toApiDocument(updated) };
  } catch (error) { normalizeDomainWriteError(error); }
}

export async function deleteEquipmentCategory(categoryId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const equipment = store.database().collection<EquipmentDocument>('equipment');
  if (await equipment.countDocuments({ category_id: categoryId }) > 0) throw new MongoDomainError('Cannot delete a category that is used by equipment.', 409, 'conflict');
  const result = await store.database().collection<EquipmentCategoryDocument>('equipment_categories').deleteOne({ _id: categoryId });
  if (!result.deletedCount) throw new MongoDomainError('Equipment category not found.', 404, 'not_found');
  return { ok: true };
}

export async function listEquipment(options: { search?: string; categoryId?: string; maintenanceStatus?: EquipmentDocument['maintenance_status'] } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const filter: Filter<EquipmentDocument> = { is_active: 1 };
  if (options.categoryId) filter.category_id = options.categoryId;
  if (options.maintenanceStatus) filter.maintenance_status = options.maintenanceStatus;
  if (options.search?.trim()) {
    const search = escapedSearch(options.search.trim());
    filter.$or = [{ name: search }, { equipment_code: search }, { serial_number: search }];
  }
  const [equipment, categories] = await Promise.all([
    store.database().collection<EquipmentDocument>('equipment').find(filter).sort({ name: 1 }).toArray(),
    store.database().collection<EquipmentCategoryDocument>('equipment_categories').find({}).toArray(),
  ]);
  const categoryById = new Map(categories.map(category => [category._id, category]));
  return { equipment: equipment.map(row => ({ ...toApiDocument(row), category_name: categoryById.get(row.category_id)?.name ?? null })) };
}

export async function getEquipment(equipmentId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const equipment = await store.database().collection<EquipmentDocument>('equipment').findOne({ _id: equipmentId });
  if (!equipment) throw new MongoDomainError('Equipment not found.', 404, 'not_found');
  const [category, movements] = await Promise.all([
    store.database().collection<EquipmentCategoryDocument>('equipment_categories').findOne({ _id: equipment.category_id }),
    store.database().collection<EquipmentMovementDocument>('equipment_movements').find({ equipment_id: equipmentId }).sort({ movement_date: -1, created_at: -1 }).limit(300).toArray(),
  ]);
  return { equipment: { ...toApiDocument(equipment), category_name: category?.name ?? null }, movements: movements.map(toApiDocument) };
}

export async function createEquipment(input: unknown, adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = equipmentInputSchema.parse(input);
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const category = await store.database().collection<EquipmentCategoryDocument>('equipment_categories').findOne({ _id: body.categoryId }, { session });
      if (!category) throw new MongoDomainError('Equipment category not found.', 404, 'not_found');
      const id = newMongoId();
      const code = await nextMongoSequentialCode(store, 'EQP', 'EQP', 4, session);
      const now = new Date().toISOString();
      const qty = body.trackingMode === 'INDIVIDUAL' ? 1 : body.totalQty;
      const equipment: EquipmentDocument = {
        _id: id, equipment_code: code, name: body.name, category_id: body.categoryId,
        tracking_mode: body.trackingMode, serial_number: body.serialNumber || null,
        total_qty: qty, available_qty: qty, issued_qty: 0, damaged_qty: 0, lost_qty: 0,
        maintenance_status: body.maintenanceStatus, notes: body.notes || null, is_active: 1, is_demo: 0,
        created_at: now, updated_at: now,
      };
      await store.database().collection<EquipmentDocument>('equipment').insertOne(equipment, { session });
      await writeMongoActivity(store, { adminId, action: 'EQUIPMENT_CREATED', entityType: 'EQUIPMENT', entityId: id, summary: `Added equipment ${code} (${body.name}) x${qty}` }, session);
      return { equipment: toApiDocument(equipment) };
    });
  } catch (error) { normalizeDomainWriteError(error); }
}

export async function updateEquipment(equipmentId: string, input: unknown, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = equipmentInputSchema.partial().parse(input);
  const collection = store.database().collection<EquipmentDocument>('equipment');
  const existing = await collection.findOne({ _id: equipmentId, is_active: 1 });
  if (!existing) throw new MongoDomainError('Equipment not found.', 404, 'not_found');
  const categoryId = body.categoryId ?? existing.category_id;
  if (!await store.database().collection<EquipmentCategoryDocument>('equipment_categories').findOne({ _id: categoryId })) throw new MongoDomainError('Equipment category not found.', 404, 'not_found');
  const updated: EquipmentDocument = {
    ...existing, name: body.name ?? existing.name, category_id: categoryId,
    serial_number: body.serialNumber !== undefined ? body.serialNumber : existing.serial_number,
    maintenance_status: body.maintenanceStatus ?? existing.maintenance_status,
    notes: body.notes !== undefined ? body.notes : existing.notes, updated_at: new Date().toISOString(),
  };
  await collection.replaceOne({ _id: equipmentId }, updated);
  return { equipment: toApiDocument(updated) };
}

export async function setEquipmentActive(equipmentId: string, isActive: boolean, store: MongoDomainStore = defaultMongoDomainStore) {
  const result = await store.database().collection<EquipmentDocument>('equipment').updateOne({ _id: equipmentId }, { $set: { is_active: isActive ? 1 : 0, updated_at: new Date().toISOString() } });
  if (!result.matchedCount) throw new MongoDomainError('Equipment not found.', 404, 'not_found');
  return { ok: true, isActive };
}

export async function listEquipmentMovements(options: { equipmentId?: string; orderId?: string; limit?: number } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const filter: Filter<EquipmentMovementDocument> = {};
  if (options.equipmentId) filter.equipment_id = options.equipmentId;
  if (options.orderId) filter.order_id = options.orderId;
  const rows = await store.database().collection<EquipmentMovementDocument>('equipment_movements').find(filter).sort({ movement_date: -1, created_at: -1 }).limit(Math.min(300, Math.max(1, options.limit ?? 300))).toArray();
  const [equipment, orders] = await Promise.all([
    store.database().collection<EquipmentDocument>('equipment').find({}).toArray(),
    store.database().collection<OrderDocument>('orders').find({}).toArray(),
  ]);
  const equipmentById = new Map(equipment.map(row => [row._id, row]));
  const ordersById = new Map(orders.map(row => [row._id, row]));
  return { movements: rows.flatMap(row => {
    const item = equipmentById.get(row.equipment_id);
    if (!item) return [];
    const order = row.order_id ? ordersById.get(row.order_id) : null;
    return [{ ...toApiDocument(row), equipment_code: item.equipment_code, equipment_name: item.name, tracking_mode: item.tracking_mode, order_code: order?.order_code ?? null, order_title: order?.title ?? null }];
  }) };
}

export async function recordEquipmentMovement(input: EquipmentMovementInput, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = equipmentMovementInputSchema.parse(input);
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const collection = store.database().collection<EquipmentDocument>('equipment');
      const equipment = await collection.findOne({ _id: body.equipmentId, is_active: 1 }, { session });
      if (!equipment) throw new MongoDomainError('Equipment not found or inactive.', 404, 'not_found');
      if (body.orderId && !await store.database().collection<OrderDocument>('orders').findOne({ _id: body.orderId, is_deleted: 0 }, { session })) throw new MongoDomainError('Linked order not found.', 404, 'not_found');
      const qty = body.quantity;
      let total = equipment.total_qty; let available = equipment.available_qty; let issued = equipment.issued_qty;
      let damaged = equipment.damaged_qty; let lost = equipment.lost_qty; let maintenanceStatus = equipment.maintenance_status;
      switch (body.movementType) {
        case 'ADD_STOCK': total += qty; available += qty; break;
        case 'ISSUE':
          if (available < qty) throw new MongoDomainError(`Equipment unavailable: ${equipment.name} has ${available} available, requested ${qty}`);
          if (maintenanceStatus === 'RETIRED' || maintenanceStatus === 'IN_REPAIR') throw new MongoDomainError(`Cannot issue ${equipment.name} while status is ${maintenanceStatus}`);
          available -= qty; issued += qty; break;
        case 'RETURN':
          if (issued < qty) throw new MongoDomainError(`Cannot return ${qty}; only ${issued} currently issued out`);
          issued -= qty;
          if ((body.conditionOnReturn ?? 'GOOD') === 'DAMAGED') { damaged += qty; maintenanceStatus = 'NEEDS_MAINTENANCE'; }
          else if (body.conditionOnReturn === 'LOST') lost += qty;
          else available += qty;
          break;
        case 'MARK_DAMAGED':
          if (available >= qty) available -= qty;
          else if (issued >= qty) issued -= qty;
          else throw new MongoDomainError(`Insufficient stock to mark ${qty} damaged`);
          damaged += qty; maintenanceStatus = 'NEEDS_MAINTENANCE'; break;
        case 'MARK_LOST':
          if (issued >= qty) issued -= qty;
          else if (available >= qty) available -= qty;
          else throw new MongoDomainError(`Insufficient stock to mark ${qty} lost`);
          lost += qty; break;
        case 'MAINTENANCE_OUT':
          if (available < qty) throw new MongoDomainError(`Need ${qty} available units to send for maintenance`);
          available -= qty; damaged += qty; maintenanceStatus = 'IN_REPAIR'; break;
        case 'MAINTENANCE_IN':
          if (damaged < qty) throw new MongoDomainError(`Only ${damaged} damaged/in-repair units recorded`);
          damaged -= qty; available += qty; maintenanceStatus = damaged === 0 ? 'GOOD' : 'NEEDS_MAINTENANCE'; break;
      }
      const now = new Date().toISOString();
      const update = await collection.updateOne({
        _id: equipment._id, total_qty: equipment.total_qty, available_qty: equipment.available_qty,
        issued_qty: equipment.issued_qty, damaged_qty: equipment.damaged_qty, lost_qty: equipment.lost_qty,
      }, { $set: { total_qty: total, available_qty: available, issued_qty: issued, damaged_qty: damaged, lost_qty: lost, maintenance_status: maintenanceStatus, updated_at: now } }, { session });
      if (!update.matchedCount) throw new MongoDomainError('Concurrent equipment update conflict; please retry.', 409, 'conflict');
      const movement: EquipmentMovementDocument = {
        _id: newMongoId(), equipment_id: equipment._id, order_id: body.orderId || null,
        movement_type: body.movementType, quantity: qty,
        condition_on_return: body.conditionOnReturn ?? null, person_name: body.personName,
        movement_date: body.movementDate, notes: body.notes || null, created_by_admin_id: input.adminId ?? null, created_at: now,
      };
      await store.database().collection<EquipmentMovementDocument>('equipment_movements').insertOne(movement, { session });
      await writeMongoActivity(store, { adminId: input.adminId, action: `EQUIPMENT_${body.movementType}`, entityType: 'EQUIPMENT', entityId: equipment._id, summary: `${body.movementType} ${qty}x ${equipment.name} (${body.personName})`, metadata: { movementId: movement._id, orderId: body.orderId, available, issued, damaged, lost } }, session);
      return { movementId: movement._id, total, availableQty: available, issuedQty: issued, damagedQty: damaged, lostQty: lost };
    });
  } catch (error) { normalizeDomainWriteError(error); }
}
