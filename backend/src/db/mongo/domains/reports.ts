import type { Document, Filter } from 'mongodb';
import { formatINR } from '../../../utils/currency';
import type { AttendanceDocument, CalendarEventDocument, CustomerDocument, EquipmentDocument, EquipmentMovementDocument, KarigarDocument, MaterialDocument, MaterialMovementDocument, OrderDocument, WorkTaskDocument } from './models';
import { defaultMongoDomainStore, MongoDomainError, type MongoDomainStore } from './common';
import { getMongoKarigarFinancialSummary, getMongoOrderFinancials, listMongoCustomerPayments, listMongoExpenses, listMongoKarigarPayments } from './finance';
import { getMongoMonthlyFinancialSeries } from './dashboard';
import { ORDER_TYPES } from './orders';

export interface MongoReportColumn { key: string; label: string; align?: 'left' | 'right' }
export interface MongoReportResult { reportType: string; title: string; columns: MongoReportColumn[]; rows: Array<Record<string, unknown>>; summary: Record<string, string | number> }
export interface MongoReportOptions { startDate?: string | null; endDate?: string | null; category?: string; search?: string; page?: number; pageSize?: number }

const moneyColumn = (key: string, label: string): MongoReportColumn => ({ key, label, align: 'right' });
const dateFilter = (field: string, options: MongoReportOptions): Document => options.startDate && options.endDate ? { [field]: { $gte: options.startDate, $lte: options.endDate } } : {};
const regex = (search: string | undefined): RegExp | null => search?.trim() ? new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : null;
function pageRows<T>(rows: T[], options: MongoReportOptions): T[] { const pageSize = Math.max(1, Math.min(options.pageSize ?? 1000, 5000)); const page = Math.max(1, options.page ?? 1); return rows.slice((page - 1) * pageSize, page * pageSize); }
function searchRows(rows: Array<Record<string, unknown>>, search: string | undefined): Array<Record<string, unknown>> { const rx = regex(search); return rx ? rows.filter(row => Object.values(row).some(value => value !== null && value !== undefined && rx.test(String(value)))) : rows; }
function result(reportType: string, title: string, columns: MongoReportColumn[], rows: Array<Record<string, unknown>>, summary: Record<string, string | number>): MongoReportResult { return { reportType, title, columns, rows, summary }; }

export async function getMongoReport(reportType: string, options: MongoReportOptions = {}, store: MongoDomainStore = defaultMongoDomainStore): Promise<MongoReportResult> {
  const db = store.database(); const search = regex(options.search); const range = options;
  const orderTypes = new Set(['all-orders', 'new-orders', 'confirmed-orders', 'in-progress-orders', 'completed-orders', 'delivered-orders', 'cancelled-orders', 'overdue-orders']);
  if (orderTypes.has(reportType)) {
    const status: Record<string, unknown> = reportType === 'new-orders' ? { status: 'NEW' } : reportType === 'confirmed-orders' ? { status: 'CONFIRMED' } : reportType === 'in-progress-orders' ? { status: { $in: ['MATERIAL_PENDING', 'ASSIGNED', 'IN_PROGRESS', 'READY'] } } : reportType === 'completed-orders' ? { status: 'COMPLETED' } : reportType === 'delivered-orders' ? { status: 'DELIVERED' } : reportType === 'cancelled-orders' ? { status: 'CANCELLED' } : reportType === 'overdue-orders' ? { due_date: { $lt: new Date().toISOString().slice(0, 10) }, status: { $nin: ['COMPLETED', 'DELIVERED', 'CANCELLED'] } } : {};
    const filter: Filter<OrderDocument> = { is_deleted: 0, ...status, ...dateFilter('order_date', range) };
    if (options.category) {
      const selectedType = ORDER_TYPES.find(type => type === options.category);
      if (!selectedType) return result(reportType, `${reportType.replace(/-/g, ' ')} report`, [], [], { 'Total Orders': 0, 'Total Agreed': formatINR(0), 'Total Received': formatINR(0), 'Total Pending': formatINR(0) });
      filter.order_type = selectedType;
    }
    if (search) filter.$or = [{ order_code: search }, { title: search }, { customer_name_snapshot: search }, { customer_mobile_snapshot: search }];
    const orders = await db.collection<OrderDocument>('orders').find(filter).sort({ order_date: -1, created_at: -1 }).toArray();
    const rows = await Promise.all(orders.map(async order => {
      const finance = await getMongoOrderFinancials(order._id, store);
      const received = finance?.receivedPaise ?? 0; const pending = order.status === 'CANCELLED' ? 0 : Math.max(0, order.agreed_total_paise - received);
      return { orderCode: order.order_code, orderDate: order.order_date, dueDate: order.due_date, customer: order.customer_name_snapshot, mobile: order.customer_mobile_snapshot, orderType: order.order_type, source: order.order_source, title: order.title, status: order.status, agreedInr: formatINR(order.agreed_total_paise), receivedInr: formatINR(received), pendingInr: formatINR(pending), _agreedPaise: order.agreed_total_paise, _receivedPaise: received, _pendingPaise: pending };
    }));
    const selected = pageRows(searchRows(rows, options.search), options);
    return result(reportType, `${reportType.replace(/-/g, ' ')} report`, [{ key: 'orderCode', label: 'Order ID' }, { key: 'orderDate', label: 'Order Date' }, { key: 'dueDate', label: 'Due Date' }, { key: 'customer', label: 'Customer' }, { key: 'orderType', label: 'Type' }, { key: 'title', label: 'Order Title' }, { key: 'status', label: 'Status' }, moneyColumn('agreedInr', 'Agreed Total'), moneyColumn('receivedInr', 'Received'), moneyColumn('pendingInr', 'Pending')], selected, { 'Total Orders': selected.length, 'Total Agreed': formatINR(selected.reduce((sum, row) => sum + Number(row._agreedPaise), 0)), 'Total Received': formatINR(selected.reduce((sum, row) => sum + Number(row._receivedPaise), 0)), 'Total Pending': formatINR(selected.reduce((sum, row) => sum + Number(row._pendingPaise), 0)) });
  }
  if (reportType === 'expense-report') {
    const report = await listMongoExpenses({ startDate: range.startDate ?? undefined, endDate: range.endDate ?? undefined, category: range.category, limit: range.pageSize ?? 1000, skip: ((range.page ?? 1) - 1) * (range.pageSize ?? 1000) }, store);
    const rows = searchRows(report.expenses.map(expense => ({ expenseCode: expense.expense_code, date: expense.expense_date, title: expense.title, category: expense.category, scope: expense.order_id ?? 'Business Overhead', paidTo: expense.paid_to, method: expense.payment_method, amountInr: formatINR(expense.amount_paise), _amt: expense.amount_paise })), range.search);
    return result(reportType, 'Expense Report', [{ key: 'expenseCode', label: 'Expense ID' }, { key: 'date', label: 'Date' }, { key: 'title', label: 'Title' }, { key: 'category', label: 'Category' }, { key: 'scope', label: 'Order / Overhead' }, { key: 'paidTo', label: 'Paid To' }, { key: 'method', label: 'Method' }, moneyColumn('amountInr', 'Amount')], rows, { 'Total Entries': rows.length, 'Total Expense': formatINR(rows.reduce((sum, row) => sum + Number(row._amt), 0)) });
  }
  if (reportType === 'customer-payment-report') {
    const data = await listMongoCustomerPayments({ startDate: range.startDate ?? undefined, endDate: range.endDate ?? undefined }, store);
    const rows = searchRows(data.payments.map(payment => ({ paymentCode: payment.payment_code, date: payment.payment_date, kind: payment.payment_kind, amountInr: formatINR(payment.amount_paise), method: payment.payment_method, transactionRef: payment.transaction_ref ?? '', isReversed: Boolean(payment.is_reversed), _amount: payment.is_reversed ? 0 : payment.payment_kind === 'REFUND' ? -payment.amount_paise : payment.amount_paise })), range.search);
    return result(reportType, 'Customer Payment Report', [{ key: 'paymentCode', label: 'Payment ID' }, { key: 'date', label: 'Date' }, { key: 'kind', label: 'Kind' }, moneyColumn('amountInr', 'Amount'), { key: 'method', label: 'Method' }, { key: 'transactionRef', label: 'Reference' }, { key: 'isReversed', label: 'Reversed' }], rows, { 'Total Entries': rows.length, 'Net Collections': formatINR(rows.reduce((sum, row) => sum + Number(row._amount), 0)) });
  }
  if (reportType === 'salary-report' || reportType === 'karigar-report') {
    const karigars = await db.collection<KarigarDocument>('karigars').find({ is_active: 1 }).sort({ full_name: 1 }).toArray();
    const rows = await Promise.all(karigars.map(async karigar => { const fin = await getMongoKarigarFinancialSummary(karigar._id, store); return { karigarCode: karigar.karigar_code, name: karigar.full_name, mobile: karigar.mobile, paymentType: karigar.payment_type, rateInr: formatINR(karigar.default_rate_paise), fullDays: fin.fullDays, halfDays: fin.halfDays, earnedInr: formatINR(fin.totalEarnedPaise), paidInr: formatINR(fin.totalPaidPaise), pendingInr: formatINR(fin.pendingBalancePaise), calculation: fin.formulaDescription, _earned: fin.totalEarnedPaise, _paid: fin.totalPaidPaise, _pending: fin.pendingBalancePaise }; }));
    const selected = pageRows(searchRows(rows, range.search), range);
    return result(reportType, reportType === 'salary-report' ? 'Karigar Salary & Payout Report' : 'Karigar Crew Summary Report', [{ key: 'karigarCode', label: 'ID' }, { key: 'name', label: 'Karigar' }, { key: 'mobile', label: 'Mobile' }, { key: 'paymentType', label: 'Payment Type' }, moneyColumn('earnedInr', 'Earned'), moneyColumn('paidInr', 'Paid'), moneyColumn('pendingInr', 'Pending')], selected, { Karigars: selected.length, 'Total Earned': formatINR(selected.reduce((sum, row) => sum + Number(row._earned), 0)), 'Total Paid': formatINR(selected.reduce((sum, row) => sum + Number(row._paid), 0)), 'Total Pending': formatINR(selected.reduce((sum, row) => sum + Number(row._pending), 0)) });
  }
  if (reportType === 'pending-payment-report') {
    const pending = await db.collection<OrderDocument>('orders').aggregate([
      { $match: { is_deleted: 0, status: { $ne: 'CANCELLED' }, ...dateFilter('order_date', range) } },
      { $lookup: { from: 'customer_payments', let: { orderId: '$_id' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$order_id', '$$orderId'] }, { $eq: ['$is_reversed', 0] }] } } }, { $group: { _id: null, received: { $sum: { $multiply: ['$amount_paise', { $cond: [{ $eq: ['$payment_kind', 'REFUND'] }, -1, 1] }] } } } }], as: 'payment_summary' } },
      { $set: { received: { $ifNull: [{ $first: '$payment_summary.received' }, 0] } } },
      { $set: { pending: { $subtract: ['$agreed_total_paise', '$received'] } } }, { $match: { pending: { $gt: 0 } } },
      { $sort: { pending: -1 } }, { $project: { orderCode: '$order_code', customer: '$customer_name_snapshot', mobile: '$customer_mobile_snapshot', dueDate: '$due_date', status: 1, agreedPaise: '$agreed_total_paise', receivedPaise: '$received', pendingPaise: '$pending' } },
    ]).toArray();
    const rows = pageRows(searchRows(pending.map(row => ({ orderCode: row.orderCode, customer: row.customer, mobile: row.mobile, dueDate: row.dueDate, status: row.status, agreedInr: formatINR(Number(row.agreedPaise)), receivedInr: formatINR(Number(row.receivedPaise)), pendingInr: formatINR(Number(row.pendingPaise)), _pending: Number(row.pendingPaise) })), range.search), range);
    return result(reportType, 'Pending Customer Payments Report', [{ key: 'orderCode', label: 'Order ID' }, { key: 'customer', label: 'Customer' }, { key: 'mobile', label: 'Mobile' }, { key: 'dueDate', label: 'Due Date' }, { key: 'status', label: 'Status' }, moneyColumn('agreedInr', 'Order Total'), moneyColumn('receivedInr', 'Received'), moneyColumn('pendingInr', 'Pending Due')], rows, { 'Orders With Due': rows.length, 'Total Pending Receivable': formatINR(rows.reduce((sum, row) => sum + Number(row._pending), 0)) });
  }
  if (reportType === 'monthly-business-profit-loss') {
    const monthly = await getMongoMonthlyFinancialSeries(12, store);
    const nonEmpty = monthly.filter(row => row.revenuePaise !== 0 || row.expensesPaise !== 0 || row.receivedPaise !== 0).map(row => ({ month: row.month, revenueInr: formatINR(row.revenuePaise), receivedInr: formatINR(row.receivedPaise), operatingCostInr: formatINR(row.expensesPaise), profitInr: formatINR(row.profitPaise), _revenue: row.revenuePaise, _cost: row.expensesPaise, _profit: row.profitPaise }));
    const selected = pageRows(searchRows(nonEmpty, range.search), range);
    return result(reportType, 'Monthly Business Profit & Loss Report', [{ key: 'month', label: 'Month' }, moneyColumn('revenueInr', 'Revenue'), moneyColumn('receivedInr', 'Cash Received'), moneyColumn('operatingCostInr', 'Operating Cost'), moneyColumn('profitInr', 'Net Profit')], selected, { 'Total Revenue': formatINR(selected.reduce((sum, row) => sum + Number(row._revenue), 0)), 'Total Operating Cost': formatINR(selected.reduce((sum, row) => sum + Number(row._cost), 0)), 'Net Business Profit': formatINR(selected.reduce((sum, row) => sum + Number(row._profit), 0)) });
  }
  if (reportType === 'work-progress-report') {
    const tasks = await db.collection<WorkTaskDocument>('work_tasks').find(dateFilter('start_date', range)).sort({ updated_at: -1 }).limit(Math.max(1, Math.min(range.pageSize ?? 1000, 5000))).toArray();
    const rows = await Promise.all(tasks.map(async task => {
      const [order, karigar] = await Promise.all([db.collection<OrderDocument>('orders').findOne({ _id: task.order_id }), task.karigar_id ? db.collection<KarigarDocument>('karigars').findOne({ _id: task.karigar_id }) : null]);
      return { title: task.title, orderCode: order?.order_code ?? '', karigar: karigar?.full_name ?? '-', startDate: task.start_date, expectedCompletionDate: task.expected_completion_date, status: task.status, progressPercent: task.progress_percent };
    }));
    const selected = pageRows(searchRows(rows, range.search), range);
    return result(reportType, 'Work Progress Report', [{ key: 'title', label: 'Task' }, { key: 'orderCode', label: 'Order' }, { key: 'karigar', label: 'Karigar' }, { key: 'startDate', label: 'Start' }, { key: 'expectedCompletionDate', label: 'Expected Completion' }, { key: 'status', label: 'Status' }, { key: 'progressPercent', label: 'Progress' }], selected, { Tasks: selected.length, Completed: selected.filter(row => row.status === 'COMPLETED').length, 'Average Progress': selected.length ? Math.round(selected.reduce((sum, row) => sum + Number(row.progressPercent), 0) / selected.length) : 0 });
  }
  if (reportType === 'order-profit-loss') {
    const orders = await db.collection<OrderDocument>('orders').find({ is_deleted: 0, ...dateFilter('order_date', range) }).sort({ order_date: -1 }).toArray();
    const rows = await Promise.all(orders.map(async order => { const fin = await getMongoOrderFinancials(order._id, store); return { orderCode: order.order_code, title: order.title, customer: order.customer_name_snapshot, status: order.status, revenueInr: formatINR(fin?.revenuePaise ?? 0), costInr: formatINR(fin?.totalOrderCostPaise ?? 0), profitInr: formatINR(fin?.actualProfitPaise ?? 0), _profit: fin?.actualProfitPaise ?? 0 }; }));
    const selected = pageRows(searchRows(rows, range.search), range);
    return result(reportType, 'Order-wise Profit & Loss Report', [{ key: 'orderCode', label: 'Order ID' }, { key: 'title', label: 'Order' }, { key: 'customer', label: 'Customer' }, { key: 'status', label: 'Status' }, moneyColumn('revenueInr', 'Revenue'), moneyColumn('costInr', 'Cost'), moneyColumn('profitInr', 'Profit')], selected, { Orders: selected.length, 'Net Profit': formatINR(selected.reduce((sum, row) => sum + Number(row._profit), 0)) });
  }
  if (reportType === 'monthly-order-summary') {
    const rows = await db.collection<OrderDocument>('orders').aggregate([{ $match: { is_deleted: 0, ...dateFilter('order_date', range) } }, { $group: { _id: { $substrBytes: ['$order_date', 0, 7] }, total_count: { $sum: 1 }, finished_count: { $sum: { $cond: [{ $in: ['$status', ['COMPLETED', 'DELIVERED']] }, 1, 0] } }, cancelled_count: { $sum: { $cond: [{ $eq: ['$status', 'CANCELLED'] }, 1, 0] } }, revenue_paise: { $sum: { $cond: [{ $ne: ['$status', 'CANCELLED'] }, '$agreed_total_paise', 0] } } } }, { $sort: { _id: -1 } }]).toArray();
    const formatted = rows.map(row => ({ month: String(row._id), totalOrders: Number(row.total_count), completedDelivered: Number(row.finished_count), cancelled: Number(row.cancelled_count), revenueInr: formatINR(Number(row.revenue_paise)), _rev: Number(row.revenue_paise) }));
    return result(reportType, 'Monthly Order Summary', [{ key: 'month', label: 'Month' }, { key: 'totalOrders', label: 'Total Orders' }, { key: 'completedDelivered', label: 'Completed / Delivered' }, { key: 'cancelled', label: 'Cancelled' }, moneyColumn('revenueInr', 'Agreed Revenue')], pageRows(searchRows(formatted, range.search), range), { Months: formatted.length, 'Total Orders': formatted.reduce((sum, row) => sum + row.totalOrders, 0), 'Total Revenue': formatINR(formatted.reduce((sum, row) => sum + row._rev, 0)) });
  }
  if (reportType === 'customer-report') {
    const customers = await db.collection<CustomerDocument>('customers').find({}).sort({ full_name: 1 }).toArray();
    const rows = await Promise.all(customers.map(async customer => {
      const orderFilter: Filter<OrderDocument> = { customer_id: customer._id, is_deleted: 0, ...dateFilter('order_date', range) };
      const [orders, billedRows, payments] = await Promise.all([db.collection<OrderDocument>('orders').countDocuments(orderFilter), db.collection<OrderDocument>('orders').aggregate<{ total: number }>([{ $match: { ...orderFilter, status: { $ne: 'CANCELLED' } } }, { $group: { _id: null, total: { $sum: '$agreed_total_paise' } } }]).toArray(), listMongoCustomerPayments({ customerId: customer._id, startDate: range.startDate ?? undefined, endDate: range.endDate ?? undefined }, store)]);
      const billed = Number(billedRows[0]?.total ?? 0); const paid = payments.totalCollectedPaise;
      return { customerCode: customer.customer_code, name: customer.full_name, mobile: customer.primary_mobile, city: customer.city || '-', orders, billedInr: formatINR(billed), collectedInr: formatINR(paid), outstandingInr: formatINR(Math.max(0, billed - paid)), _billed: billed, _paid: paid, _out: Math.max(0, billed - paid) };
    }));
    const selected = pageRows(searchRows(rows, range.search), range);
    return result(reportType, 'Customer Directory & Billing Report', [{ key: 'customerCode', label: 'Customer ID' }, { key: 'name', label: 'Full Name' }, { key: 'mobile', label: 'Mobile' }, { key: 'city', label: 'City' }, { key: 'orders', label: 'Orders' }, moneyColumn('billedInr', 'Total Billed'), moneyColumn('collectedInr', 'Collected'), moneyColumn('outstandingInr', 'Outstanding')], selected, { Customers: selected.length, 'Total Billed': formatINR(selected.reduce((sum, row) => sum + Number(row._billed), 0)), 'Total Collected': formatINR(selected.reduce((sum, row) => sum + Number(row._paid), 0)), 'Total Outstanding': formatINR(selected.reduce((sum, row) => sum + Number(row._out), 0)) });
  }
  if (reportType === 'attendance-report') {
    const attendance = await db.collection<AttendanceDocument>('attendance').find(dateFilter('attendance_date', range)).sort({ attendance_date: -1 }).toArray();
    const rows = await Promise.all(attendance.map(async row => { const [karigar, order] = await Promise.all([db.collection<KarigarDocument>('karigars').findOne({ _id: row.karigar_id }), row.order_id ? db.collection<OrderDocument>('orders').findOne({ _id: row.order_id }) : null]); return { date: row.attendance_date, karigarCode: karigar?.karigar_code ?? '', karigarName: karigar?.full_name ?? '', status: row.status, orderCode: order?.order_code ?? '-', dailyRateInr: formatINR(row.daily_rate_snapshot_paise), earnedInr: formatINR(row.earned_paise), notes: row.notes ?? '', _earned: row.earned_paise }; }));
    const selected = pageRows(searchRows(rows, range.search), range);
    return result(reportType, 'Attendance Register Report', [{ key: 'date', label: 'Date' }, { key: 'karigarCode', label: 'ID' }, { key: 'karigarName', label: 'Karigar' }, { key: 'status', label: 'Status' }, { key: 'orderCode', label: 'Order' }, moneyColumn('dailyRateInr', 'Daily Rate'), moneyColumn('earnedInr', 'Earned'), { key: 'notes', label: 'Notes' }], selected, { Entries: selected.length, Present: selected.filter(row => row.status === 'PRESENT').length, 'Half Day': selected.filter(row => row.status === 'HALF_DAY').length, 'Total Wage Accrued': formatINR(selected.reduce((sum, row) => sum + Number(row._earned), 0)) });
  }
  if (reportType === 'material-usage-report') {
    const data = await db.collection<MaterialMovementDocument>('material_movements').find(dateFilter('movement_date', range)).sort({ movement_date: -1, created_at: -1 }).toArray();
    const rows = await Promise.all(data.map(async move => { const [material, order] = await Promise.all([db.collection<MaterialDocument>('materials').findOne({ _id: move.material_id }), move.order_id ? db.collection<OrderDocument>('orders').findOne({ _id: move.order_id }) : null]); return { date: move.movement_date, materialCode: material?.material_code ?? '', materialName: material?.name ?? '', movementType: move.movement_type, qty: `${move.quantity} ${material?.unit ?? ''}`.trim(), orderCode: order?.order_code ?? '-', person: move.person_name, valueInr: formatINR(move.total_cost_paise), _val: move.total_cost_paise }; }));
    const selected = pageRows(searchRows(rows, range.search), range);
    return result(reportType, 'Material Usage & Movement Report', [{ key: 'date', label: 'Date' }, { key: 'materialCode', label: 'Material ID' }, { key: 'materialName', label: 'Material' }, { key: 'movementType', label: 'Movement' }, { key: 'qty', label: 'Qty' }, { key: 'orderCode', label: 'Order' }, { key: 'person', label: 'Person' }, moneyColumn('valueInr', 'Value')], selected, { Movements: selected.length, 'Consumed/Loss Value': formatINR(selected.filter(row => ['CONSUMED', 'DAMAGED', 'LOST'].includes(String(row.movementType))).reduce((sum, row) => sum + Number(row._val), 0)) });
  }
  if (reportType === 'equipment-movement-report') {
    const moves = await db.collection<EquipmentMovementDocument>('equipment_movements').find(dateFilter('movement_date', range)).sort({ movement_date: -1, created_at: -1 }).toArray();
    const rows = await Promise.all(moves.map(async move => { const [equipment, order] = await Promise.all([db.collection<EquipmentDocument>('equipment').findOne({ _id: move.equipment_id }), move.order_id ? db.collection<OrderDocument>('orders').findOne({ _id: move.order_id }) : null]); return { date: move.movement_date, equipmentCode: equipment?.equipment_code ?? '', equipmentName: equipment?.name ?? '', movementType: move.movement_type, quantity: move.quantity, condition: move.condition_on_return ?? '-', orderCode: order?.order_code ?? '-', person: move.person_name }; }));
    const selected = pageRows(searchRows(rows, range.search), range);
    return result(reportType, 'Equipment Movement Report', [{ key: 'date', label: 'Date' }, { key: 'equipmentCode', label: 'Equipment ID' }, { key: 'equipmentName', label: 'Equipment' }, { key: 'movementType', label: 'Movement' }, { key: 'quantity', label: 'Qty' }, { key: 'condition', label: 'Condition' }, { key: 'orderCode', label: 'Order' }, { key: 'person', label: 'Person' }], selected, { 'Total Movements': selected.length });
  }
  if (reportType === 'calendar-report') {
    const events = await db.collection<CalendarEventDocument>('calendar_events').find({ ...dateFilter('start_datetime', range) }).sort({ start_datetime: 1 }).toArray();
    return result(reportType, 'Calendar & Event Report', [{ key: 'title', label: 'Title' }, { key: 'type', label: 'Type' }, { key: 'start', label: 'Start' }, { key: 'end', label: 'End' }, { key: 'location', label: 'Location' }], pageRows(searchRows(events.map(event => ({ title: event.title, type: event.event_type, start: event.start_datetime, end: event.end_datetime, location: event.location ?? '' })), range.search), range), { Events: events.length });
  }
  if (reportType === 'karigar-payment-report') {
    const data = await listMongoKarigarPayments({ startDate: range.startDate ?? undefined, endDate: range.endDate ?? undefined }, store);
    return result(reportType, 'Karigar Payment Report', [{ key: 'payoutCode', label: 'Payout ID' }, { key: 'date', label: 'Date' }, { key: 'kind', label: 'Kind' }, moneyColumn('amount', 'Amount'), { key: 'reversed', label: 'Reversed' }], pageRows(searchRows(data.payouts.map(row => ({ payoutCode: row.payout_code, date: row.payment_date, kind: row.payment_kind, amount: formatINR(row.amount_paise), reversed: Boolean(row.is_reversed) })), range.search), range), { Payouts: data.payouts.length, 'Net Paid': formatINR(data.payouts.filter(row => row.is_reversed === 0).reduce((sum, row) => sum + row.amount_paise, 0)) });
  }
  throw new MongoDomainError(`Unsupported MongoDB report type: ${reportType}`, 400, 'validation');
}
