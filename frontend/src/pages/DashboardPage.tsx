import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BarChart,
  Bar,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from 'recharts';
import {
  ShoppingBag,
  Sparkles,
  CheckCircle2,
  Clock,
  Truck,
  CalendarClock,
  AlertTriangle,
  IndianRupee,
  Wallet,
  ReceiptIndianRupee,
  Banknote,
  TrendingUp,
  PackageOpen,
  Plus,
  Activity,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatINR, formatDateShort, formatDateTimeIST, ORDER_STATUS_LABELS, ORDER_TYPE_LABELS } from '../lib/format';
import {
  Button,
  Card,
  DemoBadge,
  ErrorState,
  LoadingState,
  OrderTypeBadge,
  PageHeader,
  StatCard,
  StatusBadge,
} from '../components/ui/Primitives';

const PRESETS = [
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This Week' },
  { key: 'month', label: 'This Month' },
  { key: 'last_month', label: 'Last Month' },
  { key: 'year', label: 'This Year' },
  { key: 'all', label: 'All Time' },
  { key: 'custom', label: 'Custom' },
];

const STATUS_COLORS: Record<string, string> = {
  NEW: '#F4A261',
  CONFIRMED: '#38BDF8',
  MATERIAL_PENDING: '#F59E0B',
  ASSIGNED: '#A855F7',
  IN_PROGRESS: '#F59E0B',
  READY: '#10B981',
  COMPLETED: '#22C55E',
  DELIVERED: '#16A34A',
  CANCELLED: '#EF4444',
};

export function DashboardPage() {
  const navigate = useNavigate();
  const [preset, setPreset] = useState('all');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState<any>(null);

  const load = useCallback(async () => {
    if (preset === 'custom' && (!customStart || !customEnd)) return;
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/api/dashboard', {
        preset,
        startDate: preset === 'custom' ? customStart : undefined,
        endDate: preset === 'custom' ? customEnd : undefined,
      });
      setData(res);
    } catch (err: any) {
      setError(err.message || 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }, [preset, customStart, customEnd]);

  useEffect(() => {
    load();
  }, [load]);

  const k = data?.kpis;
  const s = data?.sections;
  const charts = data?.charts;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Business Command Center"
        subtitle="Real-time operational & financial metrics computed strictly from persistent records"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => navigate('/orders/new')}>
              <Plus className="w-3.5 h-3.5" /> New Order
            </Button>
            <Button size="sm" variant="secondary" onClick={() => navigate('/attendance')}>
              Attendance
            </Button>
          </div>
        }
      />

      {/* Date Filter Bar */}
      <Card className="p-3 flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-[#A3A3A3] mr-1">Period:</span>
        {PRESETS.map(p => (
          <button
            key={p.key}
            onClick={() => setPreset(p.key)}
            className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              preset === p.key
                ? 'bg-[#F4A261] text-[#111111]'
                : 'bg-[#171717] text-[#A3A3A3] hover:text-white border border-[#383838]'
            }`}
          >
            {p.label}
          </button>
        ))}
        {preset === 'custom' && (
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <input
              type="date"
              value={customStart}
              onChange={e => setCustomStart(e.target.value)}
              className="bg-[#171717] border border-[#383838] rounded-lg px-2.5 py-1 text-xs text-white"
            />
            <span className="text-xs text-[#A3A3A3]">to</span>
            <input
              type="date"
              value={customEnd}
              onChange={e => setCustomEnd(e.target.value)}
              className="bg-[#171717] border border-[#383838] rounded-lg px-2.5 py-1 text-xs text-white"
            />
          </div>
        )}
      </Card>

      {loading && !data ? (
        <LoadingState />
      ) : error ? (
        <ErrorState message={error} onRetry={load} />
      ) : (
        <>
          {/* 14 Main KPI Cards (Operational + Financial) */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3">
            <StatCard label="Total Orders" value={k.totalOrders} icon={ShoppingBag} onClick={() => navigate('/orders')} />
            <StatCard label="New Orders" value={k.newOrders} tone="accent" icon={Sparkles} onClick={() => navigate('/orders?status=NEW')} />
            <StatCard label="Confirmed" value={k.confirmedOrders} icon={CheckCircle2} onClick={() => navigate('/orders?status=CONFIRMED')} />
            <StatCard label="In Progress" value={k.inProgressOrders} tone="warning" icon={Clock} onClick={() => navigate('/orders?status=IN_PROGRESS')} />
            <StatCard label="Completed" value={k.completedOrders} tone="success" icon={CheckCircle2} onClick={() => navigate('/orders?status=COMPLETED')} />
            <StatCard label="Delivered" value={k.deliveredOrders} tone="success" icon={Truck} onClick={() => navigate('/orders?status=DELIVERED')} />
            <StatCard
              label="Upcoming / Overdue"
              value={`${k.upcomingOrders} / ${k.overdueOrders}`}
              tone={k.overdueOrders > 0 ? 'danger' : 'default'}
              icon={k.overdueOrders > 0 ? AlertTriangle : CalendarClock}
              subtext="7d upcoming · overdue"
              onClick={() => navigate(k.overdueOrders > 0 ? '/orders?overdueOnly=true' : '/calendar')}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <StatCard
              label="Total Revenue"
              value={formatINR(k.totalRevenuePaise)}
              subtext="Agreed non-cancelled"
              icon={IndianRupee}
              onClick={() => navigate('/reports?report=order-profit-loss')}
            />
            <StatCard
              label="Amount Received"
              value={formatINR(k.amountReceivedPaise)}
              tone="success"
              subtext="Actual payments collected"
              icon={Wallet}
              onClick={() => navigate('/customer-payments')}
            />
            <StatCard
              label="Pending Customer"
              value={formatINR(k.pendingCustomerPaymentsPaise)}
              tone={k.pendingCustomerPaymentsPaise > 0 ? 'warning' : 'default'}
              subtext="Receivables balance"
              icon={Clock}
              onClick={() => navigate('/customer-payments')}
            />
            <StatCard
              label="Total Expenses"
              value={formatINR(k.totalExpensesPaise)}
              subtext="Materials + Order + Overhead"
              icon={ReceiptIndianRupee}
              onClick={() => navigate('/expenses')}
            />
            <StatCard
              label="Karigar Salary Pending"
              value={formatINR(k.karigarSalaryPendingPaise)}
              tone={k.karigarSalaryPendingPaise > 0 ? 'warning' : 'default'}
              subtext={`Earned ${formatINR(k.karigarSalaryEarnedPaise)}`}
              icon={Banknote}
              onClick={() => navigate('/salaries')}
            />
            <StatCard
              label="Net Profit"
              value={formatINR(k.netProfitPaise)}
              tone={k.netProfitPaise >= 0 ? 'accent' : 'danger'}
              subtext="Revenue − Costs & Labour"
              icon={TrendingUp}
              onClick={() => navigate('/reports?report=monthly-business-profit-loss')}
            />
          </div>

          {/* Charts Row */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* 1. Monthly Income vs Expenses */}
            <Card className="p-4">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">Monthly Income vs Expenses</h3>
                  <p className="text-[11px] text-[#A3A3A3]">Last 6 months (INR ₹)</p>
                </div>
              </div>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={charts.monthlySeries}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#383838" vertical={false} />
                    <XAxis dataKey="month" stroke="#A3A3A3" fontSize={11} />
                    <YAxis stroke="#A3A3A3" fontSize={11} />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#1B1B1B', borderColor: '#383838', borderRadius: 8, fontSize: 12 }}
                      formatter={(v: any) => [`₹${Number(v).toLocaleString('en-IN')}`, '']}
                    />
                    <Bar dataKey="revenue" name="Revenue" fill="#F4A261" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="expenses" name="Total Cost" fill="#525252" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>

            {/* 2. Monthly Profit Chart */}
            <Card className="p-4">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">Monthly Net Profit</h3>
                  <p className="text-[11px] text-[#A3A3A3]">Accrual profit trend (INR ₹)</p>
                </div>
              </div>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={charts.monthlySeries}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#383838" vertical={false} />
                    <XAxis dataKey="month" stroke="#A3A3A3" fontSize={11} />
                    <YAxis stroke="#A3A3A3" fontSize={11} />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#1B1B1B', borderColor: '#383838', borderRadius: 8, fontSize: 12 }}
                      formatter={(v: any) => [`₹${Number(v).toLocaleString('en-IN')}`, 'Net Profit']}
                    />
                    <Area type="monotone" dataKey="profit" stroke="#22C55E" fill="#22C55E" fillOpacity={0.18} strokeWidth={2} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </Card>

            {/* 3. Order Status Distribution */}
            <Card className="p-4">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">Order Status Distribution</h3>
                  <p className="text-[11px] text-[#A3A3A3]">Pipeline breakdown</p>
                </div>
              </div>
              {charts.statusDistribution.length === 0 ? (
                <div className="h-56 flex items-center justify-center text-xs text-[#A3A3A3]">No orders in selected period</div>
              ) : (
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      layout="vertical"
                      data={charts.statusDistribution.map((d: any) => ({
                        ...d,
                        label: ORDER_STATUS_LABELS[d.status] || d.status,
                      }))}
                      margin={{ left: 10 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#383838" horizontal={false} />
                      <XAxis type="number" stroke="#A3A3A3" fontSize={11} allowDecimals={false} />
                      <YAxis dataKey="label" type="category" stroke="#A3A3A3" fontSize={11} width={96} />
                      <Tooltip contentStyle={{ backgroundColor: '#1B1B1B', borderColor: '#383838', borderRadius: 8, fontSize: 12 }} />
                      <Bar dataKey="count" name="Orders" radius={[0, 4, 4, 0]}>
                        {charts.statusDistribution.map((entry: any, idx: number) => (
                          <Cell key={idx} fill={STATUS_COLORS[entry.status] || '#F4A261'} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Card>
          </div>

          {/* Operational Queues: Recent Orders, Upcoming Deadlines, Overdue Alerts */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* 4. Recent Orders */}
            <Card className="p-4 lg:col-span-2">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold text-white">Recent Orders</h3>
                <button onClick={() => navigate('/orders')} className="text-xs text-[#F4A261] hover:underline">
                  View all →
                </button>
              </div>
              {s.recentOrders.length === 0 ? (
                <p className="text-xs text-[#A3A3A3] py-6 text-center">No orders created yet.</p>
              ) : (
                <div className="space-y-2">
                  {s.recentOrders.map((o: any) => (
                    <div
                      key={o.id}
                      onClick={() => navigate(`/orders/${o.id}`)}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-lg bg-[#1D1D1D] hover:bg-[#2D2D2D] border border-[#383838] cursor-pointer transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-xs font-semibold text-[#F4A261]">{o.order_code}</span>
                          <OrderTypeBadge orderType={o.order_type} />
                          <DemoBadge isDemo={o.is_demo} />
                        </div>
                        <div className="text-sm font-medium text-white truncate mt-1">{o.title}</div>
                        <div className="text-xs text-[#A3A3A3]">{o.customer_name_snapshot} · Due {formatDateShort(o.due_date)}</div>
                      </div>
                      <div className="flex items-center sm:flex-col sm:items-end justify-between gap-1 shrink-0">
                        <span className="text-sm font-semibold tabular-nums text-white">{formatINR(o.agreed_total_paise)}</span>
                        <StatusBadge status={o.status} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            {/* 5 & 6. Overdue + Upcoming Deadlines */}
            <div className="space-y-4">
              <Card className="p-4">
                <div className="flex items-center justify-between mb-2.5">
                  <div className="flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
                    <h3 className="text-sm font-semibold text-white">Overdue Order Alerts</h3>
                  </div>
                  <span className="text-xs text-[#EF4444] font-semibold">{s.overdueAlerts.length}</span>
                </div>
                {s.overdueAlerts.length === 0 ? (
                  <p className="text-xs text-[#22C55E] py-2">All active orders are on schedule.</p>
                ) : (
                  <div className="space-y-2">
                    {s.overdueAlerts.map((o: any) => (
                      <div
                        key={o.id}
                        onClick={() => navigate(`/orders/${o.id}`)}
                        className="p-2.5 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/30 cursor-pointer hover:bg-[#EF4444]/15"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold text-[#EF4444]">{o.order_code}</span>
                          <span className="text-[11px] text-[#EF4444]">Due {formatDateShort(o.due_date)}</span>
                        </div>
                        <div className="text-xs font-medium text-white truncate mt-0.5">{o.title}</div>
                        <div className="text-[11px] text-[#A3A3A3]">{o.customer_name_snapshot}</div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <Card className="p-4">
                <div className="flex items-center justify-between mb-2.5">
                  <div className="flex items-center gap-1.5">
                    <CalendarClock className="w-4 h-4 text-[#F4A261]" />
                    <h3 className="text-sm font-semibold text-white">Upcoming Deadlines</h3>
                  </div>
                  <button onClick={() => navigate('/calendar')} className="text-xs text-[#F4A261] hover:underline">
                    Calendar →
                  </button>
                </div>
                {s.upcomingDeadlines.length === 0 ? (
                  <p className="text-xs text-[#A3A3A3] py-2">No upcoming deadlines.</p>
                ) : (
                  <div className="space-y-2">
                    {s.upcomingDeadlines.slice(0, 5).map((o: any) => (
                      <div
                        key={o.id}
                        onClick={() => navigate(`/orders/${o.id}`)}
                        className="p-2 rounded-lg bg-[#1D1D1D] border border-[#383838] cursor-pointer hover:bg-[#2D2D2D] flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-white truncate">
                            <span className="text-[#F4A261] font-mono mr-1">{o.order_code}</span>
                            {o.title}
                          </div>
                          <div className="text-[11px] text-[#A3A3A3]">{o.customer_name_snapshot}</div>
                        </div>
                        <span className="text-[11px] font-medium text-[#F59E0B] shrink-0">{formatDateShort(o.due_date)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </div>
          </div>

          {/* Bottom 4 Operational & Financial Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* 7. Low Stock Alerts */}
            <Card className="p-4">
              <div className="flex items-center justify-between mb-2.5">
                <div className="flex items-center gap-1.5">
                  <PackageOpen className="w-4 h-4 text-[#F59E0B]" />
                  <h3 className="text-sm font-semibold text-white">Low-Stock Alerts</h3>
                </div>
                <button onClick={() => navigate('/materials')} className="text-xs text-[#F4A261] hover:underline">
                  Materials →
                </button>
              </div>
              {s.lowStockAlerts.length === 0 ? (
                <p className="text-xs text-[#22C55E] py-3">All material stocks are healthy.</p>
              ) : (
                <div className="space-y-2">
                  {s.lowStockAlerts.map((m: any) => (
                    <div key={m.id} className="p-2 rounded-lg bg-[#F59E0B]/10 border border-[#F59E0B]/30 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-white truncate">{m.name}</div>
                        <div className="text-[11px] text-[#A3A3A3]">Min: {m.min_stock_level} {m.unit}</div>
                      </div>
                      <span className="text-xs font-bold tabular-nums text-[#F59E0B] shrink-0">
                        {m.available_qty} {m.unit}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            {/* 8. Pending Karigar Payments */}
            <Card className="p-4">
              <div className="flex items-center justify-between mb-2.5">
                <h3 className="text-sm font-semibold text-white">Pending Karigar Salaries</h3>
                <button onClick={() => navigate('/salaries')} className="text-xs text-[#F4A261] hover:underline">
                  Pay →
                </button>
              </div>
              {s.pendingKarigarPayments.length === 0 ? (
                <p className="text-xs text-[#A3A3A3] py-3">No unpaid karigar balances.</p>
              ) : (
                <div className="space-y-2">
                  {s.pendingKarigarPayments.slice(0, 5).map((kp: any) => (
                    <div
                      key={kp.id}
                      onClick={() => navigate(`/karigars/${kp.id}`)}
                      className="p-2 rounded-lg bg-[#1D1D1D] border border-[#383838] cursor-pointer hover:bg-[#2D2D2D] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-white truncate">{kp.full_name}</div>
                        <div className="text-[11px] text-[#A3A3A3]">{kp.karigar_code}</div>
                      </div>
                      <span className="text-xs font-semibold tabular-nums text-[#F4A261] shrink-0">
                        {formatINR(kp.pendingBalancePaise)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            {/* 9. Pending Customer Payments */}
            <Card className="p-4">
              <div className="flex items-center justify-between mb-2.5">
                <h3 className="text-sm font-semibold text-white">Pending Customer Payments</h3>
                <button onClick={() => navigate('/customer-payments')} className="text-xs text-[#F4A261] hover:underline">
                  Collect →
                </button>
              </div>
              {s.pendingCustomerPayments.length === 0 ? (
                <p className="text-xs text-[#A3A3A3] py-3">All active orders are fully collected.</p>
              ) : (
                <div className="space-y-2">
                  {s.pendingCustomerPayments.slice(0, 5).map((cp: any) => (
                    <div
                      key={cp.id}
                      onClick={() => navigate(`/orders/${cp.id}`)}
                      className="p-2 rounded-lg bg-[#1D1D1D] border border-[#383838] cursor-pointer hover:bg-[#2D2D2D] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-white truncate">{cp.customer_name_snapshot}</div>
                        <div className="text-[11px] text-[#A3A3A3] font-mono">{cp.order_code}</div>
                      </div>
                      <span className="text-xs font-semibold tabular-nums text-[#F59E0B] shrink-0">
                        {formatINR(cp.pending_paise)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            {/* 10. Recent Business Activities */}
            <Card className="p-4">
              <div className="flex items-center gap-1.5 mb-2.5">
                <Activity className="w-4 h-4 text-[#F4A261]" />
                <h3 className="text-sm font-semibold text-white">Recent Activity</h3>
              </div>
              {s.recentActivities.length === 0 ? (
                <p className="text-xs text-[#A3A3A3] py-3">No logged activities yet.</p>
              ) : (
                <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                  {s.recentActivities.slice(0, 8).map((a: any) => (
                    <div key={a.id} className="text-xs border-l-2 border-[#383838] pl-2.5 py-0.5">
                      <div className="text-white leading-snug">{a.summary}</div>
                      <div className="text-[10px] text-[#737373] mt-0.5">{formatDateTimeIST(a.created_at)}</div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>

          {/* Order Types Breakdown Strip */}
          {charts.typeDistribution?.length > 0 && (
            <Card className="p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#A3A3A3] mb-3">
                Revenue by Order Category
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                {charts.typeDistribution.map((t: any) => (
                  <div key={t.order_type} className="p-3 rounded-lg bg-[#1D1D1D] border border-[#383838]">
                    <div className="text-xs text-[#A3A3A3]">{ORDER_TYPE_LABELS[t.order_type] || t.order_type}</div>
                    <div className="text-base font-semibold text-white tabular-nums mt-0.5">{formatINR(t.revenue_paise)}</div>
                    <div className="text-[11px] text-[#F4A261]">{t.count} order(s)</div>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
