import type { Document } from 'mongodb';
import { todayIST } from '../../../utils/dates';
import { createCustomer } from './customers';
import { createKarigar } from './karigars';
import { createOrder } from './orders';
import { createMaterial } from './materials';
import { createEquipment, createEquipmentCategory } from './equipment';
import { createWorkTask } from './tasks';
import { defaultMongoDomainStore, runDomainTransaction, writeMongoActivity, type MongoDomainStore } from './common';
import { deleteGridFSFile } from '../gridfs';
import type { AdminDocument, CustomerDocument, EquipmentDocument, ExpenseDocument, KarigarDocument, MaterialDocument, OrderAttachmentDocument, OrderDocument } from './models';

const demoCollections = ['customers', 'karigars', 'materials', 'equipment', 'orders'] as const;

export async function getMongoDemoStats(store: MongoDomainStore = defaultMongoDomainStore) {
  const counts = await Promise.all(demoCollections.map(name => store.database().collection(name).countDocuments({ is_demo: 1 })));
  const [tasks, assignments, attendance, expenses] = await Promise.all(['work_tasks', 'karigar_assignments', 'attendance', 'expenses'].map(name => store.database().collection(name).countDocuments({ is_demo: 1 })));
  const [customers, karigars, materials, equipment, orders] = counts;
  const demoMode = counts.some(count => count > 0) || tasks + assignments + attendance + expenses > 0;
  return { hasDemoData: demoMode, demoMode, demoOrders: orders, demoCustomers: customers, demoKarigars: karigars, customers, karigars, materials, equipment, orders, tasks, assignments, attendance, expenses };
}

export async function seedMongoDemoData(adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  if ((await getMongoDemoStats(store)).demoMode) return { seeded: false, message: 'Demo data is already present.' };
  const admin = await store.database().collection<AdminDocument>('admins').findOne({ _id: adminId });
  if (!admin) throw new Error('Admin account not found.');
  const suffix = `${Date.now()}`;
  const today = todayIST();
  const customer = await createCustomer({ fullName: 'Demo Customer', primaryMobile: suffix.slice(-10), city: 'Demo City', notes: 'Sample data' }, adminId, store);
  const karigar = await createKarigar({ fullName: 'Demo Artisan', mobile: `8${suffix.slice(-9)}`, skills: ['Stitching'], workCategory: 'Tailoring', joiningDate: today, paymentType: 'DAILY_WAGE', defaultRatePaise: 120000, notes: 'Sample data' }, adminId, store);
  const material = await createMaterial({ name: 'Demo Fabric', category: 'Fabric', unit: 'meter', availableQty: 25, minStockLevel: 5, costPerUnitPaise: 15000, notes: 'Sample data' }, { id: adminId, name: admin.name }, store);
  const category = await createEquipmentCategory({ name: 'Demo Equipment', trackingMode: 'QUANTITY', description: 'Sample data' }, store);
  const equipment = await createEquipment({ name: 'Demo Sewing Machine', categoryId: category.category.id, trackingMode: 'QUANTITY', totalQty: 2, maintenanceStatus: 'GOOD', notes: 'Sample data' }, adminId, store);
  const createdOrder = await createOrder({ customerId: customer.customer.id, orderType: 'PRODUCT', orderSource: 'DIRECT', orderDate: today, dueDate: today, priority: 'MEDIUM', status: 'IN_PROGRESS', title: 'Demo Custom Outfit', description: 'Sample order', agreedTotalPaise: 2500000, estimatedCostPaise: 800000, specialInstructions: null, internalNotes: null, items: [{ itemName: 'Custom Outfit', quantity: 1, unit: 'piece', unitPricePaise: 2500000 }] }, adminId, null, store);
  const order = createdOrder.order;
  const task = await createWorkTask({ orderId: order.id, karigarId: karigar.karigar.id, title: 'Prepare demo outfit', startDate: today, expectedCompletionDate: today, progressPercent: 35, status: 'IN_PROGRESS', initialNote: 'Demo task' }, adminId, null, store);
  const db = store.database();
  await Promise.all([
    db.collection<CustomerDocument>('customers').updateOne({ _id: customer.customer.id }, { $set: { is_demo: 1 } }),
    db.collection<KarigarDocument>('karigars').updateOne({ _id: karigar.karigar.id }, { $set: { is_demo: 1 } }),
    db.collection<MaterialDocument>('materials').updateOne({ _id: material.material.id }, { $set: { is_demo: 1 } }),
    db.collection<EquipmentDocument>('equipment').updateOne({ _id: equipment.equipment.id }, { $set: { is_demo: 1 } }),
    db.collection<OrderDocument>('orders').updateOne({ _id: order.id }, { $set: { is_demo: 1 } }),
    db.collection<Document & { _id: string }>('work_tasks').updateOne({ _id: task.task.id }, { $set: { is_demo: 1 } }),
  ]);
  await writeMongoActivity(store, { adminId, action: 'DEMO_DATA_LOADED', entityType: 'SYSTEM', summary: 'Loaded sample MongoDB business data.' });
  return { seeded: true, message: 'Sample demo data loaded.' };
}

export async function clearMongoDemoData(adminId: string, store: MongoDomainStore = defaultMongoDomainStore) {
  const db = store.database();
  const [orders, customers, karigars, materials, equipment] = await Promise.all([
    db.collection<OrderDocument>('orders').find({ is_demo: 1 }, { projection: { _id: 1 } }).toArray(),
    db.collection<CustomerDocument>('customers').find({ is_demo: 1 }, { projection: { _id: 1 } }).toArray(),
    db.collection<KarigarDocument>('karigars').find({ is_demo: 1 }, { projection: { _id: 1 } }).toArray(),
    db.collection<MaterialDocument>('materials').find({ is_demo: 1 }, { projection: { _id: 1 } }).toArray(),
    db.collection<EquipmentDocument>('equipment').find({ is_demo: 1 }, { projection: { _id: 1, category_id: 1 } }).toArray(),
  ]);
  const ids = {
    orders: orders.map(row => row._id), customers: customers.map(row => row._id), karigars: karigars.map(row => row._id),
    materials: materials.map(row => row._id), equipment: equipment.map(row => row._id),
  };
  const demoAttachments = await db.collection<OrderAttachmentDocument>('order_attachments').find(
    { order_id: { $in: ids.orders } },
    { projection: { gridfs_file_id: 1, storage_path: 1 } }
  ).toArray();
  const demoExpenseFiles = await db.collection<ExpenseDocument>('expenses').find(
    { $or: [{ is_demo: 1 }, { order_id: { $in: ids.orders } }] },
    { projection: { receipt_gridfs_file_id: 1, receipt_path: 1 } }
  ).toArray();
  await runDomainTransaction(store, async session => {
    const demoNotifications = await db.collection<Document & { _id: string }>('notifications').find(
      { entity_id: { $in: [...ids.orders, ...ids.karigars, ...ids.materials, ...ids.equipment] } },
      { projection: { _id: 1 }, session }
    ).toArray();
    const demoExpenses = await db.collection<Document & { _id: string }>('expenses').find(
      { $or: [{ is_demo: 1 }, { order_id: { $in: ids.orders } }] },
      { projection: { _id: 1 }, session }
    ).toArray();
    const linkedDeletes: Array<[string, Document]> = [
      ['notification_outbox', { notification_id: { $in: demoNotifications.map(row => row._id) } }],
      ['notifications', { entity_id: { $in: [...ids.orders, ...ids.karigars, ...ids.materials, ...ids.equipment] } }],
      ['calendar_events', { $or: [{ order_id: { $in: ids.orders } }, { karigar_id: { $in: ids.karigars } }] }],
      ['scheduled_reminders', { entity_id: { $in: [...ids.orders, ...ids.karigars, ...ids.materials, ...ids.equipment] } }],
      ['customer_payments', { $or: [{ order_id: { $in: ids.orders } }, { customer_id: { $in: ids.customers } }] }],
      ['karigar_payments', { $or: [{ order_id: { $in: ids.orders } }, { karigar_id: { $in: ids.karigars } }] }],
      ['expenses', { $or: [{ is_demo: 1 }, { order_id: { $in: ids.orders } }] }],
      ['expense_audit_logs', { expense_id: { $in: demoExpenses.map(row => row._id) } }],
      ['material_movements', { $or: [{ material_id: { $in: ids.materials } }, { order_id: { $in: ids.orders } }] }],
      ['equipment_movements', { $or: [{ equipment_id: { $in: ids.equipment } }, { order_id: { $in: ids.orders } }] }],
      ['attendance', { $or: [{ order_id: { $in: ids.orders } }, { karigar_id: { $in: ids.karigars } }] }],
      ['work_tasks', { $or: [{ order_id: { $in: ids.orders } }, { karigar_id: { $in: ids.karigars } }, { is_demo: 1 }] }],
      ['karigar_assignments', { $or: [{ order_id: { $in: ids.orders } }, { karigar_id: { $in: ids.karigars } }] }],
      ['order_attachments', { order_id: { $in: ids.orders } }], ['order_status_history', { order_id: { $in: ids.orders } }],
      ['order_items', { order_id: { $in: ids.orders } }],
    ];
    for (const [name, filter] of linkedDeletes) await db.collection<Document>(name).deleteMany(filter, { session });
    for (const [name, values] of Object.entries(ids)) if (values.length) await db.collection<Document & { _id: string }>(name).deleteMany({ _id: { $in: values } }, { session });
    const categoryIds = [...new Set(equipment.map(row => row.category_id))];
    for (const categoryId of categoryIds) {
      const equipmentCount = await db.collection<EquipmentDocument>('equipment').countDocuments({ category_id: categoryId }, { session });
      if (equipmentCount === 0) await db.collection<Document & { _id: string }>('equipment_categories').deleteOne({ _id: categoryId, name: 'Demo Equipment' }, { session });
    }
    return true;
  });
  for (const att of demoAttachments) {
    await deleteGridFSFile(db, { fileId: att.gridfs_file_id, filename: att.storage_path }).catch(() => {});
  }
  for (const exp of demoExpenseFiles) {
    if (exp.receipt_gridfs_file_id || exp.receipt_path) {
      await deleteGridFSFile(db, { fileId: exp.receipt_gridfs_file_id, filename: exp.receipt_path }).catch(() => {});
    }
  }
  await writeMongoActivity(store, { adminId, action: 'DEMO_DATA_CLEARED', entityType: 'SYSTEM', summary: 'Removed sample MongoDB business data.' });
  return { cleared: true, message: 'Demo data removed.' };
}
