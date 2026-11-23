import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, Upload, Search, Copy, Eye, Edit, AlertTriangle, ChevronLeft, ChevronRight } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import {
  formatDateShort,
  formatINR,
  ORDER_SOURCE_LABELS,
  ORDER_STATUS_FLOW,
  ORDER_STATUS_LABELS,
  ORDER_TYPE_LABELS,
} from '../lib/format';
import {
  Button,
  Card,
  DemoBadge,
  EmptyState,
  ErrorState,
  LoadingState,
  OrderTypeBadge,
  PageHeader,
  StatusBadge,
} from '../components/ui/Primitives';

const TYPE_TABS = [
  { key: '', label: 'All Types' },
  { key: 'YOUTUBE_LIVE', label: 'YouTube Live' },
  { key: 'PRODUCT', label: 'Product' },
  { key: 'SERVICE', label: 'Service / Work' },
  { key: 'EVENT_PRODUCTION', label: 'Event / Production' },
  { key: 'CUSTOM', label: 'Custom' },
];

export function OrdersPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { showToast } = useToast();

  const [search, setSearch] = useState('');
  const [orderType, setOrderType] = useState('');
  const [status, setStatus] = useState(searchParams.get('status') || '');
  const [orderSource, setOrderSource] = useState('');
  const [overdueOnly, setOverdueOnly] = useState(searchParams.get('overdueOnly') === 'true');
  const [sortBy, setSortBy] = useState('created_at');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [orders, setOrders] = useState<any[]>([]);
  const [pagination, setPagination] = useState({ page: 1, total: 0, totalPages: 1 });

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/api/orders', {
        search,
        orderType,
        status,
        orderSource,
        overdueOnly: overdueOnly ? 'true' : '',
        sortBy,
        sortDir,
        page,
        limit: 20,
      });
      setOrders(res.orders || []);
      setPagination(res.pagination || { page: 1, total: 0, totalPages: 1 });
    } catch (err: any) {
      setError(err.message || 'Failed to load orders');
    } finally {
      setLoading(false);
    }
  }, [search, orderType, status, orderSource, overdueOnly, sortBy, sortDir, page]);

  useEffect(() => {
    load();
  }, [load]);

  const handleDuplicate = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    try {
      const res = await api.post(`/api/orders/${id}/duplicate`);
      showToast(`Duplicated as ${res.order.order_code}`, 'success');
      navigate(`/orders/${res.order.id}`);
    } catch (err: any) {
      showToast(err.message || 'Duplicate failed', 'error');
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Orders & Production Bookings"
        subtitle="Manage YouTube Live orders, retail products, services, and complete event productions from one unified pipeline"
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => navigate('/orders/import')}>
              <Upload className="w-3.5 h-3.5" /> Import Excel/CSV
            </Button>
            <Button size="sm" onClick={() => navigate('/orders/new')}>
              <Plus className="w-3.5 h-3.5" /> New Order
            </Button>
          </>
        }
      />

      {/* Order Type Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {TYPE_TABS.map(t => (
          <button
            key={t.key}
            onClick={() => {
              setOrderType(t.key);
              setPage(1);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
              orderType === t.key
                ? 'bg-[#F4A261] text-[#111111]'
                : 'bg-[#242424] text-[#A3A3A3] hover:text-white border border-[#383838]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Filters Bar */}
      <Card className="p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
        <div className="lg:col-span-2 relative">
          <Search className="w-4 h-4 text-[#A3A3A3] absolute left-3 top-2.5" />
          <input
            value={search}
            onChange={e => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search order ID, title, customer, mobile, YT ref..."
            className="w-full bg-[#171717] border border-[#383838] focus:border-[#F4A261] rounded-lg pl-9 pr-3 py-1.5 text-sm text-white outline-none"
          />
        </div>

        <select
          value={status}
          onChange={e => {
            setStatus(e.target.value);
            setPage(1);
          }}
          className="bg-[#171717] border border-[#383838] rounded-lg px-2.5 py-1.5 text-xs text-white"
        >
          <option value="">All Statuses</option>
          {ORDER_STATUS_FLOW.map(s => (
            <option key={s} value={s}>{ORDER_STATUS_LABELS[s]}</option>
          ))}
        </select>

        <select
          value={orderSource}
          onChange={e => {
            setOrderSource(e.target.value);
            setPage(1);
          }}
          className="bg-[#171717] border border-[#383838] rounded-lg px-2.5 py-1.5 text-xs text-white"
        >
          <option value="">All Sources</option>
          {Object.entries(ORDER_SOURCE_LABELS).map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>

        <select
          value={`${sortBy}:${sortDir}`}
          onChange={e => {
            const [b, d] = e.target.value.split(':');
            setSortBy(b);
            setSortDir(d as 'asc' | 'desc');
          }}
          className="bg-[#171717] border border-[#383838] rounded-lg px-2.5 py-1.5 text-xs text-white"
        >
          <option value="created_at:desc">Newest Created</option>
          <option value="due_date:asc">Earliest Due Date</option>
          <option value="order_date:desc">Latest Order Date</option>
          <option value="agreed_total_paise:desc">Highest Value</option>
        </select>

        <label className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#171717] border border-[#383838] text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={overdueOnly}
            onChange={e => {
              setOverdueOnly(e.target.checked);
              setPage(1);
            }}
            className="accent-[#EF4444]"
          />
          <span className={overdueOnly ? 'text-[#EF4444] font-medium' : 'text-[#A3A3A3]'}>Overdue Only</span>
        </label>
      </Card>

      {loading ? (
        <LoadingState />
      ) : error ? (
        <ErrorState message={error} onRetry={load} />
      ) : orders.length === 0 ? (
        <EmptyState
          title="No orders match your filters"
          description="Create a YouTube Live order, Product order, Service order, or Event booking — or import orders from Excel/CSV."
          action={
            <Button onClick={() => navigate('/orders/new')}>
              <Plus className="w-4 h-4" /> Create Order
            </Button>
          }
        />
      ) : (
        <>
          {/* Desktop Table */}
          <Card className="hidden md:block overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#383838] bg-[#1D1D1D] text-[11px] uppercase tracking-wider text-[#A3A3A3]">
                    <th className="py-2.5 px-3">Order</th>
                    <th className="py-2.5 px-3">Customer</th>
                    <th className="py-2.5 px-3">Type / Source</th>
                    <th className="py-2.5 px-3">Dates</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3 text-right">Agreed</th>
                    <th className="py-2.5 px-3 text-right">Received / Pending</th>
                    <th className="py-2.5 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#383838] text-xs">
                  {orders.map(o => (
                    <tr
                      key={o.id}
                      onClick={() => navigate(`/orders/${o.id}`)}
                      className="hover:bg-[#2D2D2D]/60 cursor-pointer transition-colors"
                    >
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-semibold text-[#F4A261]">{o.order_code}</span>
                          <DemoBadge isDemo={o.is_demo} />
                          {o.is_overdue && (
                            <span title="Overdue">
                              <AlertTriangle className="w-3.5 h-3.5 text-[#EF4444]" />
                            </span>
                          )}
                        </div>
                        <div className="text-sm font-medium text-white mt-0.5 max-w-[260px] truncate">{o.title}</div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-white font-medium">{o.customer_name_snapshot}</div>
                        <div className="text-[#A3A3A3]">{o.customer_mobile_snapshot}</div>
                      </td>
                      <td className="py-3 px-3 space-y-1">
                        <div><OrderTypeBadge orderType={o.order_type} /></div>
                        <div className="text-[11px] text-[#A3A3A3]">{ORDER_SOURCE_LABELS[o.order_source] || o.order_source}</div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-[#A3A3A3]">Ord: {formatDateShort(o.order_date)}</div>
                        <div className={o.is_overdue ? 'text-[#EF4444] font-medium' : 'text-white'}>
                          Due: {formatDateShort(o.due_date)}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <StatusBadge status={o.status} />
                      </td>
                      <td className="py-3 px-3 text-right font-semibold tabular-nums text-white">
                        {formatINR(o.agreed_total_paise)}
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums">
                        <div className="text-[#22C55E]">{formatINR(o.received_paise)}</div>
                        <div className="text-[11px] text-[#F59E0B]">
                          {o.pending_paise > 0 ? `Due ${formatINR(o.pending_paise)}` : 'Paid'}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <div className="inline-flex items-center gap-1" onClick={e => e.stopPropagation()}>
                          <button
                            onClick={() => navigate(`/orders/${o.id}`)}
                            className="p-1.5 rounded hover:bg-[#383838] text-[#A3A3A3] hover:text-white"
                            title="View Workspace"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => navigate(`/orders/${o.id}/edit`)}
                            className="p-1.5 rounded hover:bg-[#383838] text-[#A3A3A3] hover:text-white"
                            title="Edit Order"
                          >
                            <Edit className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={e => handleDuplicate(e, o.id)}
                            className="p-1.5 rounded hover:bg-[#383838] text-[#A3A3A3] hover:text-[#F4A261]"
                            title="Duplicate Order"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {/* Mobile Cards */}
          <div className="md:hidden space-y-2.5">
            {orders.map(o => (
              <Card key={o.id} className="p-3.5 space-y-2" onClick={() => navigate(`/orders/${o.id}`)}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-xs font-semibold text-[#F4A261]">{o.order_code}</span>
                    <OrderTypeBadge orderType={o.order_type} />
                    <DemoBadge isDemo={o.is_demo} />
                  </div>
                  <StatusBadge status={o.status} />
                </div>
                <div className="text-sm font-semibold text-white">{o.title}</div>
                <div className="flex items-center justify-between text-xs text-[#A3A3A3]">
                  <span>{o.customer_name_snapshot} · {o.customer_mobile_snapshot}</span>
                  <span className={o.is_overdue ? 'text-[#EF4444] font-medium' : ''}>
                    Due {formatDateShort(o.due_date)}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-[#383838] text-xs tabular-nums">
                  <span className="text-white font-semibold">Total: {formatINR(o.agreed_total_paise)}</span>
                  <span className="text-[#22C55E]">Paid: {formatINR(o.received_paise)}</span>
                  <span className="text-[#F59E0B]">Due: {formatINR(o.pending_paise)}</span>
                </div>
              </Card>
            ))}
          </div>

          {/* Pagination */}
          <div className="flex items-center justify-between text-xs text-[#A3A3A3]">
            <span>
              Showing {orders.length} of {pagination.total} orders (Page {pagination.page} / {pagination.totalPages})
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                disabled={page <= 1}
                onClick={() => setPage(p => Math.max(1, p - 1))}
              >
                <ChevronLeft className="w-3.5 h-3.5" /> Prev
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage(p => p + 1)}
              >
                Next <ChevronRight className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
