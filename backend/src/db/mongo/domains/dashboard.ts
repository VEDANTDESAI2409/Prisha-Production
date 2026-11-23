import type { Document } from 'mongodb';
import { addDaysIST, getMonthBuckets, resolveDateRange, todayIST } from '../../../utils/dates';
import { getMongoBusinessFinancialSummary } from './finance';
import { defaultMongoDomainStore, type MongoDomainStore } from './common';
import type { OrderDocument } from './models';

export async function getMongoMonthlyFinancialSeries(monthsBack = 6, store: MongoDomainStore = defaultMongoDomainStore) {
  const buckets = getMonthBuckets(Math.max(1, Math.min(monthsBack, 24)));
  const series = [];
  for (const bucket of buckets) {
    const summary = await getMongoBusinessFinancialSummary(bucket.start, bucket.end, store);
    series.push({ month: bucket.label, monthKey: bucket.key, revenue: Math.round(summary.totalRevenuePaise / 100), received: Math.round(summary.amountReceivedPaise / 100), expenses: Math.round(summary.totalBusinessCostPaise / 100), profit: Math.round(summary.netProfitPaise / 100), revenuePaise: summary.totalRevenuePaise, receivedPaise: summary.amountReceivedPaise, expensesPaise: summary.totalBusinessCostPaise, profitPaise: summary.netProfitPaise });
  }
  return series;
}

export async function getMongoDashboard(options: { startDate?: string | null; endDate?: string | null } = {}, store: MongoDomainStore = defaultMongoDomainStore) {
  const today = todayIST(); const upcomingEnd = addDaysIST(today, 7);
  const dateMatch: Document = options.startDate && options.endDate ? { order_date: { $gte: options.startDate, $lte: options.endDate } } : {};
  const orders = store.database().collection<OrderDocument>('orders');
  const statusGroups = await orders.aggregate<{ _id: string; count: number }>([{ $match: { is_deleted: 0, ...dateMatch } }, { $group: { _id: '$status', count: { $sum: 1 } } }]).toArray();
  const counts = new Map(statusGroups.map(group => [group._id, group.count]));
  const totalOrders = statusGroups.reduce((sum, row) => sum + row.count, 0);
  const inProgressOrders = ['MATERIAL_PENDING', 'ASSIGNED', 'IN_PROGRESS', 'READY'].reduce((sum, status) => sum + (counts.get(status) ?? 0), 0);
  const operational = await orders.aggregate<{ upcoming: number; overdue: number }>([
    { $match: { is_deleted: 0 } },
    { $group: { _id: null, upcoming: { $sum: { $cond: [{ $and: [{ $gte: ['$due_date', today] }, { $lte: ['$due_date', upcomingEnd] }, { $not: [{ $in: ['$status', ['COMPLETED', 'DELIVERED', 'CANCELLED']] }] }] }, 1, 0] } }, overdue: { $sum: { $cond: [{ $and: [{ $lt: ['$due_date', today] }, { $not: [{ $in: ['$status', ['COMPLETED', 'DELIVERED', 'CANCELLED']] }] }] }, 1, 0] } } } },
  ]).toArray();
  const typeDistribution = await orders.aggregate([{ $match: { is_deleted: 0, ...dateMatch } }, { $group: { _id: '$order_type', count: { $sum: 1 }, revenue_paise: { $sum: { $cond: [{ $ne: ['$status', 'CANCELLED'] }, '$agreed_total_paise', 0] } } } }, { $sort: { count: -1 } }, { $project: { _id: 0, order_type: '$_id', count: 1, revenue_paise: 1 } }]).toArray();
  const statusDistribution = statusGroups.map(row => ({ status: row._id, count: row.count })).sort((a, b) => b.count - a.count);
  const finance = await getMongoBusinessFinancialSummary(options.startDate ?? null, options.endDate ?? null, store);
  const [monthlySeries, recentOrders, upcomingDeadlines, overdueAlerts, lowStockAlerts, pendingCustomerPayments, recentActivities] = await Promise.all([
    getMongoMonthlyFinancialSeries(6, store),
    orders.aggregate([
      { $match: { is_deleted: 0 } }, { $sort: { created_at: -1 } }, { $limit: 8 },
      { $lookup: { from: 'customer_payments', let: { orderId: '$_id' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$order_id', '$$orderId'] }, { $eq: ['$is_reversed', 0] }] } } }, { $group: { _id: null, received_paise: { $sum: { $multiply: ['$amount_paise', { $cond: [{ $eq: ['$payment_kind', 'REFUND'] }, -1, 1] }] } } } }], as: 'payment_summary' } },
      { $project: { id: '$_id', order_code: 1, title: 1, order_type: 1, order_source: 1, status: 1, priority: 1, order_date: 1, due_date: 1, customer_name_snapshot: 1, agreed_total_paise: 1, is_demo: 1, received_paise: { $ifNull: [{ $first: '$payment_summary.received_paise' }, 0] } } },
    ]).toArray(),
    orders.find({ is_deleted: 0, due_date: { $gte: today }, status: { $nin: ['COMPLETED', 'DELIVERED', 'CANCELLED'] } }, { projection: { _id: 1, order_code: 1, title: 1, due_date: 1, status: 1, customer_name_snapshot: 1 } }).sort({ due_date: 1 }).limit(8).toArray(),
    orders.find({ is_deleted: 0, due_date: { $lt: today }, status: { $nin: ['COMPLETED', 'DELIVERED', 'CANCELLED'] } }, { projection: { _id: 1, order_code: 1, title: 1, due_date: 1, status: 1, customer_name_snapshot: 1 } }).sort({ due_date: 1 }).limit(8).toArray(),
    store.database().collection('materials').find({ is_active: 1, $expr: { $lte: ['$available_qty', '$min_stock_level'] } }, { projection: { _id: 1, material_code: 1, name: 1, category: 1, available_qty: 1, min_stock_level: 1, unit: 1 } }).sort({ available_qty: 1 }).limit(8).toArray(),
    orders.aggregate([
      { $match: { is_deleted: 0, status: { $ne: 'CANCELLED' } } },
      { $lookup: { from: 'customer_payments', let: { orderId: '$_id' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$order_id', '$$orderId'] }, { $eq: ['$is_reversed', 0] }] } } }, { $group: { _id: null, received: { $sum: { $multiply: ['$amount_paise', { $cond: [{ $eq: ['$payment_kind', 'REFUND'] }, -1, 1] }] } } } }], as: 'pay' } },
      { $set: { received_paise: { $ifNull: [{ $first: '$pay.received' }, 0] } } }, { $set: { pending_paise: { $subtract: ['$agreed_total_paise', '$received_paise'] } } }, { $match: { pending_paise: { $gt: 0 } } }, { $sort: { pending_paise: -1 } }, { $limit: 8 },
      { $project: { id: '$_id', order_code: 1, title: 1, status: 1, due_date: 1, customer_id: 1, customer_name_snapshot: 1, customer_mobile_snapshot: 1, agreed_total_paise: 1, is_demo: 1, received_paise: 1, pending_paise: 1 } },
    ]).toArray(),
    store.database().collection('activity_logs').find({}, { projection: { _id: 0, id: '$_id', action: 1, entity_type: 1, entity_id: 1, summary: 1, created_at: 1 } }).sort({ created_at: -1 }).limit(12).toArray(),
  ]);
  const pendingKarigarPayments = await store.database().collection('karigars').aggregate([
    { $match: { is_active: 1 } },
    { $lookup: { from: 'attendance', let: { karigarId: '$_id' }, pipeline: [{ $match: { $expr: { $eq: ['$karigar_id', '$$karigarId'] } } }, { $group: { _id: null, earned: { $sum: '$earned_paise' } } }], as: 'attendance_summary' } },
    { $lookup: { from: 'karigar_assignments', let: { karigarId: '$_id' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$karigar_id', '$$karigarId'] }, { $ne: ['$work_status', 'CANCELLED'] }, { $in: ['$payment_type', ['FIXED_PER_ORDER', 'CUSTOM']] }] } } }, { $group: { _id: null, earned: { $sum: '$agreed_rate_paise' } } }], as: 'assignment_summary' } },
    { $lookup: { from: 'karigar_payments', let: { karigarId: '$_id' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$karigar_id', '$$karigarId'] }, { $eq: ['$is_reversed', 0] }] } } }, { $group: { _id: null, paid: { $sum: '$amount_paise' } } }], as: 'payment_summary' } },
    { $set: { attendance_earned: { $ifNull: [{ $first: '$attendance_summary.earned' }, 0] }, assignment_earned: { $ifNull: [{ $first: '$assignment_summary.earned' }, 0] }, totalPaidPaise: { $ifNull: [{ $first: '$payment_summary.paid' }, 0] } } },
    { $set: { totalEarnedPaise: { $add: ['$attendance_earned', '$assignment_earned'] } } },
    { $set: { pendingBalancePaise: { $subtract: ['$totalEarnedPaise', '$totalPaidPaise'] } } },
    { $match: { pendingBalancePaise: { $gt: 0 } } }, { $sort: { pendingBalancePaise: -1 } }, { $limit: 8 },
    { $project: { _id: 0, id: '$_id', karigar_code: 1, full_name: 1, mobile: 1, payment_type: 1, is_demo: 1, totalEarnedPaise: 1, totalPaidPaise: 1, pendingBalancePaise: 1 } },
  ]).toArray();
  const range = options.startDate && options.endDate ? resolveDateRange('custom', options.startDate, options.endDate) : resolveDateRange('all');
  return {
    range,
    kpis: { totalOrders, newOrders: counts.get('NEW') ?? 0, confirmedOrders: counts.get('CONFIRMED') ?? 0, inProgressOrders, completedOrders: counts.get('COMPLETED') ?? 0, deliveredOrders: counts.get('DELIVERED') ?? 0, cancelledOrders: counts.get('CANCELLED') ?? 0, upcomingOrders: operational[0]?.upcoming ?? 0, overdueOrders: operational[0]?.overdue ?? 0, ...finance },
    charts: { monthlySeries, statusDistribution, typeDistribution },
    sections: {
      recentOrders,
      upcomingDeadlines: upcomingDeadlines.map(({ _id, ...row }) => ({ ...row, id: _id })),
      overdueAlerts: overdueAlerts.map(({ _id, ...row }) => ({ ...row, id: _id })),
      lowStockAlerts: lowStockAlerts.map(({ _id, ...row }) => ({ ...row, id: _id })),
      pendingKarigarPayments, pendingCustomerPayments, recentActivities,
    },
  };
}
