import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Plus, Search, Users } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { formatPaise } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  DemoBadge,
  EmptyState,
  Input,
  LoadingState,
  Modal,
  PageHeader,
  Textarea,
} from '../components/ui/Primitives';

export function CustomersPage() {
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState({
    fullName: '',
    primaryMobile: '',
    alternateMobile: '',
    email: '',
    address: '',
    city: '',
    notes: '',
  });
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({
        search,
        status: includeInactive ? 'all' : 'active',
      });
      const res = await api.get(`/api/customers?${q}`);
      setItems(res.customers || []);
    } catch (err: any) {
      showToast(err.message || 'Failed to load customers', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setForm({ fullName: '', primaryMobile: '', alternateMobile: '', email: '', address: '', city: '', notes: '' });
      setModalOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    load();
  }, [search, includeInactive]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post('/api/customers', form);
      showToast('Customer added', 'success');
      setModalOpen(false);
      setForm({ fullName: '', primaryMobile: '', alternateMobile: '', email: '', address: '', city: '', notes: '' });
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to create customer', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Customers"
        subtitle="Centralized customer directory with duplicate mobile protection & order payment history"
        actions={
          <Button size="sm" onClick={() => setModalOpen(true)}>
            <Plus className="w-4 h-4" /> New Customer
          </Button>
        }
      />

      <Card className="p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-[#737373] absolute left-3 top-2.5" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search by customer name, mobile, city, code..."
            className="w-full pl-9 pr-3 py-1.5 rounded-lg bg-[#171717] border border-[#383838] text-sm text-white"
          />
        </div>
        <label className="flex items-center gap-2 text-xs text-[#A3A3A3] cursor-pointer">
          <input
            type="checkbox"
            checked={includeInactive}
            onChange={e => setIncludeInactive(e.target.checked)}
            className="accent-[#F4A261]"
          />
          Show deactivated customers
        </label>
      </Card>

      {loading ? (
        <LoadingState />
      ) : items.length === 0 ? (
        <EmptyState icon={Users} title="No customers found" description="Add your first customer to start booking orders." />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#383838] bg-[#1F1F1F] text-[#A3A3A3] uppercase tracking-wider text-[11px]">
                  <th className="py-2.5 px-3">Customer</th>
                  <th className="py-2.5 px-3">Mobile</th>
                  <th className="py-2.5 px-3">City</th>
                  <th className="py-2.5 px-3 text-right">Orders</th>
                  <th className="py-2.5 px-3 text-right">Billed Value</th>
                  <th className="py-2.5 px-3 text-right">Collected</th>
                  <th className="py-2.5 px-3 text-right">Pending</th>
                  <th className="py-2.5 px-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#383838]">
                {items.map(c => (
                  <tr key={c.id} className="hover:bg-[#2D2D2D]/60">
                    <td className="py-2.5 px-3">
                      <Link to={`/customers/${c.id}`} className="font-medium text-white hover:text-[#F4A261]">
                        {c.full_name}
                      </Link>{' '}
                      <DemoBadge isDemo={c.is_demo} />
                      <div className="text-[11px] text-[#737373] font-mono">{c.customer_code}</div>
                    </td>
                    <td className="py-2.5 px-3 text-white">{c.primary_mobile}</td>
                    <td className="py-2.5 px-3 text-[#A3A3A3]">{c.city || '—'}</td>
                    <td className="py-2.5 px-3 text-right text-white">{c.total_orders}</td>
                    <td className="py-2.5 px-3 text-right text-white">{formatPaise(c.total_billed_paise)}</td>
                    <td className="py-2.5 px-3 text-right text-[#22C55E]">{formatPaise(c.total_collected_paise)}</td>
                    <td className="py-2.5 px-3 text-right font-semibold text-[#F4A261]">
                      {formatPaise(c.outstanding_paise)}
                    </td>
                    <td className="py-2.5 px-3">
                      <Badge tone={c.is_active ? 'success' : 'neutral'}>
                        {c.is_active ? 'Active' : 'Inactive'}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Add Customer">
        <form onSubmit={handleCreate} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Full Name *" required value={form.fullName} onChange={e => setForm({ ...form, fullName: e.target.value })} />
            <Input label="Primary Mobile *" required value={form.primaryMobile} onChange={e => setForm({ ...form, primaryMobile: e.target.value })} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Alternate Mobile" value={form.alternateMobile} onChange={e => setForm({ ...form, alternateMobile: e.target.value })} />
            <Input label="Email" type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="City" value={form.city} onChange={e => setForm({ ...form, city: e.target.value })} />
            <Input label="Address" value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} />
          </div>
          <Textarea label="Notes" rows={2} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>Save Customer</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
