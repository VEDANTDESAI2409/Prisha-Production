import { z } from 'zod';
import type { ClientSession, Filter } from 'mongodb';
import { defaultMongoDomainStore, escapedSearch, MongoDomainError, newMongoId, nextMongoSequentialCode, normalizeDomainWriteError, runDomainTransaction, toApiDocument, writeMongoActivity, type MongoDomainStore } from './common';
import type { MaterialDocument, MaterialMovementDocument, OrderDocument } from './models';

export const materialInputSchema = z.object({
  name: z.string().trim().min(2).max(140), category: z.string().trim().min(1).max(80),
  unit: z.string().trim().min(1).max(30), availableQty: z.coerce.number().min(0).default(0),
  minStockLevel: z.coerce.number().min(0).default(0), costPerUnitPaise: z.coerce.number().int().min(0).default(0),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const materialMovementInputSchema = z.object({
  materialId: z.string().min(1), orderId: z.string().optional().nullable(),
  movementType: z.enum(['STOCK_IN', 'ISSUED', 'CONSUMED', 'RETURNED_UNUSED', 'DAMAGED', 'LOST']),
  sourcePool: z.enum(['AVAILABLE', 'ISSUED']).optional().nullable(), quantity: z.coerce.number().positive(),
  unitCostPaise: z.coerce.number().int().min(0).optional(), movementDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  personName: z.string().trim().min(1).max(120), notes: z.string().trim().max(500).optional().nullable(),
});

export type MaterialMovementInput = z.infer<typeof materialMovementInputSchema> & { adminId?: string };

export async function listMaterials(options: { search?: string; category?: string; lowStockOnly?: boolean } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const filter: Filter<MaterialDocument> = { is_active: 1 };
  if (options.category) filter.category = options.category;
  if (options.lowStockOnly) filter.$expr = { $lte: ['$available_qty', '$min_stock_level'] };
  if (options.search?.trim()) {
    const search = escapedSearch(options.search.trim());
    filter.$or = [{ name: search }, { material_code: search }, { category: search }];
  }
  const materials = await store.database().collection<MaterialDocument>('materials').find(filter).sort({ name: 1 }).toArray();
  return { materials: materials.map(row => ({ ...toApiDocument(row), is_low_stock: row.available_qty <= row.min_stock_level })) };
}

export async function getMaterial(materialId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const material = await store.database().collection<MaterialDocument>('materials').findOne({ _id: materialId });
  if (!material) throw new MongoDomainError('Material not found.', 404, 'not_found');
  const movements = await store.database().collection<MaterialMovementDocument>('material_movements').find({ material_id: materialId }).sort({ movement_date: -1, created_at: -1 }).limit(300).toArray();
  return { material: { ...toApiDocument(material), is_low_stock: material.available_qty <= material.min_stock_level }, movements: movements.map(toApiDocument) };
}

export async function setMaterialActive(materialId: string, isActive: boolean, store: MongoDomainStore = defaultMongoDomainStore) {
  const result = await store.database().collection<MaterialDocument>('materials').updateOne({ _id: materialId }, { $set: { is_active: isActive ? 1 : 0, updated_at: new Date().toISOString() } });
  if (!result.matchedCount) throw new MongoDomainError('Material not found.', 404, 'not_found');
  return { ok: true, isActive };
}

export async function createMaterial(input: unknown, admin: { id: string; name: string }, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = materialInputSchema.parse(input);
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const id = newMongoId();
      const code = await nextMongoSequentialCode(store, 'MAT', 'MAT', 4, session);
      const now = new Date().toISOString();
      const material: MaterialDocument = {
        _id: id, material_code: code, name: body.name, category: body.category, unit: body.unit,
        available_qty: body.availableQty, issued_qty: 0, min_stock_level: body.minStockLevel,
        cost_per_unit_paise: body.costPerUnitPaise, notes: body.notes || null, is_active: 1, is_demo: 0,
        created_at: now, updated_at: now,
      };
      await store.database().collection<MaterialDocument>('materials').insertOne(material, { session });
      if (body.availableQty > 0) {
        await store.database().collection<MaterialMovementDocument>('material_movements').insertOne({
          _id: newMongoId(), material_id: id, order_id: null, movement_type: 'STOCK_IN', source_pool: null,
          quantity: body.availableQty, unit_cost_paise: body.costPerUnitPaise,
          total_cost_paise: Math.round(body.availableQty * body.costPerUnitPaise),
          movement_date: now.slice(0, 10), person_name: admin.name, notes: 'Opening stock on material creation',
          created_by_admin_id: admin.id, created_at: now,
        }, { session });
      }
      await writeMongoActivity(store, { adminId: admin.id, action: 'MATERIAL_CREATED', entityType: 'MATERIAL', entityId: id, summary: `Created material ${code} (${body.name})` }, session);
      return { material: toApiDocument(material) };
    });
  } catch (error) { normalizeDomainWriteError(error); }
}

export async function updateMaterial(materialId: string, input: unknown, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = materialInputSchema.omit({ availableQty: true }).parse(input);
  const collection = store.database().collection<MaterialDocument>('materials');
  const existing = await collection.findOne({ _id: materialId, is_active: 1 });
  if (!existing) throw new MongoDomainError('Material not found.', 404, 'not_found');
  const updated: MaterialDocument = {
    ...existing, name: body.name, category: body.category, unit: body.unit,
    min_stock_level: body.minStockLevel, cost_per_unit_paise: body.costPerUnitPaise,
    notes: body.notes || null, updated_at: new Date().toISOString(),
  };
  await collection.replaceOne({ _id: materialId }, updated);
  return { material: toApiDocument(updated) };
}

export async function listMaterialMovements(options: { materialId?: string; orderId?: string; movementType?: MaterialMovementDocument['movement_type']; limit?: number } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const filter: Filter<MaterialMovementDocument> = {};
  if (options.materialId) filter.material_id = options.materialId;
  if (options.orderId) filter.order_id = options.orderId;
  if (options.movementType) filter.movement_type = options.movementType;
  const movements = await store.database().collection<MaterialMovementDocument>('material_movements').find(filter).sort({ movement_date: -1, created_at: -1 }).limit(Math.min(300, Math.max(1, options.limit ?? 300))).toArray();
  const [materials, orders] = await Promise.all([
    store.database().collection<MaterialDocument>('materials').find({}).toArray(),
    store.database().collection<OrderDocument>('orders').find({}).toArray(),
  ]);
  const materialMap = new Map(materials.map(row => [row._id, row]));
  const orderMap = new Map(orders.map(row => [row._id, row]));
  return { movements: movements.flatMap(row => {
    const material = materialMap.get(row.material_id);
    if (!material) return [];
    const order = row.order_id ? orderMap.get(row.order_id) : null;
    return [{ ...toApiDocument(row), material_code: material.material_code, material_name: material.name, unit: material.unit, order_code: order?.order_code ?? null, order_title: order?.title ?? null }];
  }) };
}

export async function recordMaterialMovement(input: MaterialMovementInput, store: MongoDomainStore = defaultMongoDomainStore) {
  const body = materialMovementInputSchema.parse(input);
  try {
    return await runDomainTransaction(store, async (session: ClientSession) => {
      const materials = store.database().collection<MaterialDocument>('materials');
      const material = await materials.findOne({ _id: body.materialId, is_active: 1 }, { session });
      if (!material) throw new MongoDomainError('Material not found or inactive.', 404, 'not_found');
      if (body.orderId && !await store.database().collection<OrderDocument>('orders').findOne({ _id: body.orderId, is_deleted: 0 }, { session })) throw new MongoDomainError('Linked order not found.', 404, 'not_found');
      const quantity = body.quantity;
      const unitCost = body.unitCostPaise !== undefined && body.unitCostPaise >= 0 ? Math.round(body.unitCostPaise) : material.cost_per_unit_paise;
      let available = material.available_qty;
      let issued = material.issued_qty;
      let sourcePool: 'AVAILABLE' | 'ISSUED' | null = body.sourcePool ?? null;
      if (body.movementType === 'STOCK_IN') { available += quantity; sourcePool = null; }
      else if (body.movementType === 'ISSUED') {
        if (available < quantity) throw new MongoDomainError(`Insufficient available stock for ${material.name}. Available: ${available} ${material.unit}, requested: ${quantity} ${material.unit}`);
        available -= quantity; issued += quantity; sourcePool = 'AVAILABLE';
      } else if (body.movementType === 'RETURNED_UNUSED') {
        if (issued < quantity) throw new MongoDomainError(`Cannot return ${quantity} ${material.unit}; only ${issued} ${material.unit} currently issued out`);
        issued -= quantity; available += quantity; sourcePool = 'ISSUED';
      } else {
        sourcePool ??= issued >= quantity ? 'ISSUED' : 'AVAILABLE';
        if (sourcePool === 'ISSUED') {
          if (issued < quantity) throw new MongoDomainError(`Insufficient issued stock for ${material.name}. Issued out: ${issued} ${material.unit}, requested: ${quantity} ${material.unit}`);
          issued -= quantity;
        } else {
          if (available < quantity) throw new MongoDomainError(`Insufficient available stock for ${material.name}. Available: ${available} ${material.unit}, requested: ${quantity} ${material.unit}`);
          available -= quantity;
        }
      }
      const set: Partial<MaterialDocument> = { available_qty: available, issued_qty: issued, updated_at: new Date().toISOString() };
      if (body.movementType === 'STOCK_IN' && unitCost > 0) set.cost_per_unit_paise = unitCost;
      const update = await materials.updateOne({ _id: material._id, available_qty: material.available_qty, issued_qty: material.issued_qty }, { $set: set }, { session });
      if (update.matchedCount !== 1) throw new MongoDomainError('Concurrent inventory update detected; please retry.', 409, 'conflict');
      const movement: MaterialMovementDocument = {
        _id: newMongoId(), material_id: material._id, order_id: body.orderId || null,
        movement_type: body.movementType, source_pool: sourcePool, quantity,
        unit_cost_paise: unitCost, total_cost_paise: Math.round(quantity * unitCost), movement_date: body.movementDate,
        person_name: body.personName, notes: body.notes || null, created_by_admin_id: input.adminId ?? null,
        created_at: new Date().toISOString(),
      };
      await store.database().collection<MaterialMovementDocument>('material_movements').insertOne(movement, { session });
      await writeMongoActivity(store, { adminId: input.adminId, action: `MATERIAL_${body.movementType}`, entityType: 'MATERIAL', entityId: material._id, summary: `${body.movementType}: ${quantity} ${material.unit} of ${material.name} (${body.personName})`, metadata: { movementId: movement._id, orderId: body.orderId, availableQty: available, issuedQty: issued } }, session);
      return { movementId: movement._id, availableQty: available, issuedQty: issued };
    });
  } catch (error) { normalizeDomainWriteError(error); }
}
