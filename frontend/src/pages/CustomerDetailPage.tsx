import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Edit2, Plus } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { formatDate, formatPaise } from '../lib/format';
import {
  Button,
  Card,
  Input,
  LoadingState,
  Modal,
  OrderTypeBadge,
  PageHeader,
  StatCard,
  StatusBadge,
  Textarea,
} from '../components/ui/Primitives';

export function CustomerDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [editOpen, setEditOpen] = useState(false);
  const [form, setForm] = useState<any>({});
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.get(`/api/customers/${id}`);
      setData(res);
      setForm({
        fullName: res.customer.full_name,
        primaryMobile: res.customer.primary_mobile,
        alternateMobile: res.customer.alternate_mobile || '',
        email: res.customer.email || '',
        address: res.customer.address || '',
        city: res.customer.city || '',
        notes: res.customer.notes || '',
      });
    } catch (err: any) {
      showToast(err.message || 'Customer not found', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [id]);

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.put(`/api/customers/${id}`, form);
      showToast('Customer updated', 'success');
      setEditOpen(false);
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to update customer', 'error');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async () => {
    try {
      const nextState = !data.customer.is_active;
      await api.patch(`/api/customers/${id}/status`, { isActive: nextState });
      showToast(nextState ? 'Customer reactivated' : 'Customer deactivated', 'info');
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed', 'error');
    }
  };

  if (loading) return <LoadingState />;
  if (!data) return null;

  const { customer, orders, payments, stats } = data;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Button variant="ghost" size="sm" onClick={() => navigate('/customers')}>
          <ArrowLeft className="w-4 h-4" /> Back to Customers
        </Button>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={() => setEditOpen(true)}>
            <Edit2 className="w-3.5 h-3.5" /> Edit
          </Button>
          <Button variant={customer.is_active ? 'danger' : 'primary'} size="sm" onClick={toggleActive}>
            {customer.is_active ? 'Deactivate' : 'Reactivate'}
          </Button>
          <Link to="/orders/new">
            <Button size="sm"><Plus className="w-3.5 h-3.5" /> New Order</Button>
          </Link>
        </div>
      </div>

      <PageHeader
        title={customer.full_name}
        subtitle={`${customer.customer_code} · ${customer.primary_mobile} ${customer.city ? `· ${customer.city}` : ''}`}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatCard label="Total Orders" value={stats.totalOrders} />
        <StatCard label="Agreed Order Value" value={formatPaise(stats.totalBilledPaise)} />
        <StatCard label="Total Paid" value={formatPaise(stats.totalCollectedPaise)} tone="success" />
        <StatCard label="Pending Receivable" value={formatPaise(stats.outstandingPaise)} tone="accent" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-4 space-y-2 text-xs">
          <h3 className="text-sm font-semibold text-white">Profile Details</h3>
          <div className="grid grid-cols-2 gap-2">
            <div><span className="text-[#A3A3A3]">Primary Mobile:</span> <span className="text-white">{customer.primary_mobile}</span></div>
            <div><span className="text-[#A3A3A3]">Alternate Mobile:</span> <span className="text-white">{customer.alternate_mobile || '—'}</span></div>
            <div><span className="text-[#A3A3A3]">Email:</span> <span className="text-white">{customer.email || '—'}</span></div>
            <div><span className="text-[#A3A3A3]">City:</span> <span className="text-white">{customer.city || '—'}</span></div>
            <div className="col-span-2"><span className="text-[#A3A3A3]">Address:</span> <span className="text-white">{customer.address || '—'}</span></div>
            <div className="col-span-2"><span className="text-[#A3A3A3]">Notes:</span> <span className="text-white">{customer.notes || '—'}</span></div>
          </div>
        </Card>

        <Card className="p-4 space-y-2 text-xs">
          <h3 className="text-sm font-semibold text-white">Recent Payments</h3>
          {payments.length === 0 ? (
            <p className="text-[#737373]">No customer payments recorded.</p>
          ) : (
            <div className="divide-y divide-[#383838]">
              {payments.slice(0, 8).map((p: any) => (
                <div key={p.id} className="py-2 flex justify-between">
                  <div>
                    <div className="text-white font-medium">{p.order_code || 'Order'} · {p.payment_method}</div>
                    <div className="text-[#A3A3A3]">{formatDate(p.payment_date)} · {p.payment_kind}</div>
                  </div>
                  <div className={`font-semibold ${p.is_reversed ? 'line-through text-[#737373]' : 'text-[#22C55E]'}`}>
                    {formatPaise(p.amount_paise)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Card className="p-4 space-y-2">
        <h3 className="text-sm font-semibold text-white">Order History ({orders.length})</h3>
        {orders.length === 0 ? (
          <p className="text-xs text-[#737373]">No orders yet for this customer.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#383838] text-[#A3A3A3]">
                  <th className="py-2 px-2">Order</th>
                  <th className="py-2 px-2">Type</th>
                  <th className="py-2 px-2">Order Date</th>
                  <th className="py-2 px-2">Due Date</th>
                  <th className="py-2 px-2">Status</th>
                  <th className="py-2 px-2 text-right">Agreed Total</th>
                  <th className="py-2 px-2 text-right">Pending</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#383838]">
                {orders.map((o: any) => (
                  <tr key={o.id}>
                    <td className="py-2 px-2">
                      <Link to={`/orders/${o.id}`} className="text-[#F4A261] hover:underline font-medium">
                        {o.order_code} · {o.title}
                      </Link>
                    </td>
                    <td className="py-2 px-2"><OrderTypeBadge orderType={o.order_type} /></td>
                    <td className="py-2 px-2 text-[#A3A3A3]">{formatDate(o.order_date)}</td>
                    <td className="py-2 px-2 text-[#A3A3A3]">{formatDate(o.due_date)}</td>
                    <td className="py-2 px-2"><StatusBadge status={o.status} /></td>
                    <td className="py-2 px-2 text-right font-semibold text-white">{formatPaise(o.agreed_total_paise)}</td>
                    <td className="py-2 px-2 text-right font-semibold text-[#F4A261]">{formatPaise(o.pending_paise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={editOpen} onClose={() => setEditOpen(false)} title="Edit Customer">
        <form onSubmit={handleUpdate} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Full Name *" required value={form.fullName} onChange={e => setForm({ ...form, fullName: e.target.value })} />
            <Input label="Primary Mobile *" required value={form.primaryMobile} onChange={e => setForm({ ...form, primaryMobile: e.target.value })} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Alternate Mobile" value={form.alternateMobile} onChange={e => setForm({ ...form, alternateMobile: e.target.value })} />
            <Input label="Email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="City" value={form.city} onChange={e => setForm({ ...form, city: e.target.value })} />
            <Input label="Address" value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} />
          </div>
          <Textarea label="Notes" rows={2} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setEditOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>Save Changes</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
