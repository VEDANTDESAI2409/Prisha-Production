import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { HardHat, Plus, Search } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { formatPaise, rupeesInputToPaise, todayIST } from '../lib/format';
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
  Select,
  Textarea,
} from '../components/ui/Primitives';

export function KarigarsPage() {
  const { showToast } = useToast();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('active');
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    fullName: '',
    mobile: '',
    workCategory: '',
    skillsText: '',
    joiningDate: todayIST(),
    paymentType: 'DAILY_WAGE',
    defaultRateInr: '800',
    address: '',
    notes: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ search, status: statusFilter });
      const res = await api.get(`/api/karigars?${q}`);
      setItems(res.karigars || []);
    } catch (err: any) {
      showToast(err.message || 'Failed to load karigars', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [search, statusFilter]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post('/api/karigars', {
        fullName: form.fullName,
        mobile: form.mobile,
        workCategory: form.workCategory || undefined,
        skills: form.skillsText.split(',').map(s => s.trim()).filter(Boolean),
        joiningDate: form.joiningDate,
        paymentType: form.paymentType,
        defaultRatePaise: rupeesInputToPaise(form.defaultRateInr),
        address: form.address || undefined,
        notes: form.notes || undefined,
      });
      showToast('Karigar added', 'success');
      setModalOpen(false);
      setForm({
        fullName: '',
        mobile: '',
        workCategory: '',
        skillsText: '',
        joiningDate: todayIST(),
        paymentType: 'DAILY_WAGE',
        defaultRateInr: '800',
        address: '',
        notes: '',
      });
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to add karigar', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Karigars & Crew"
        subtitle="Artisans, sound/lighting technicians, camera crew & stage workers with accurate wage ledgers"
        actions={
          <Button size="sm" onClick={() => setModalOpen(true)}>
            <Plus className="w-4 h-4" /> Add Karigar / Crew
          </Button>
        }
      />

      <Card className="p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 text-[#737373] absolute left-3 top-2.5" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search by name, category, mobile, code..."
            className="w-full pl-9 pr-3 py-1.5 rounded-lg bg-[#171717] border border-[#383838] text-sm text-white"
          />
        </div>
        <Select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className="w-36 text-xs">
          <option value="active">Active Only</option>
          <option value="inactive">Inactive</option>
          <option value="all">All Workers</option>
        </Select>
      </Card>

      {loading ? (
        <LoadingState />
      ) : items.length === 0 ? (
        <EmptyState icon={HardHat} title="No karigars yet" description="Add your first worker or production crew member." />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#383838] bg-[#1F1F1F] text-[#A3A3A3] uppercase tracking-wider text-[11px]">
                  <th className="py-2.5 px-3">Karigar</th>
                  <th className="py-2.5 px-3">Category / Skills</th>
                  <th className="py-2.5 px-3">Pay Model</th>
                  <th className="py-2.5 px-3 text-right">Default Rate</th>
                  <th className="py-2.5 px-3 text-right">Earned</th>
                  <th className="py-2.5 px-3 text-right">Paid</th>
                  <th className="py-2.5 px-3 text-right">Pending Due</th>
                  <th className="py-2.5 px-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#383838]">
                {items.map(k => (
                  <tr key={k.id} className="hover:bg-[#2D2D2D]/60">
                    <td className="py-2.5 px-3">
                      <Link to={`/karigars/${k.id}`} className="font-medium text-white hover:text-[#F4A261]">
                        {k.full_name}
                      </Link>{' '}
                      <DemoBadge isDemo={k.is_demo} />
                      <div className="text-[11px] text-[#737373]">{k.karigar_code} · {k.mobile}</div>
                    </td>
                    <td className="py-2.5 px-3 text-white">
                      <div>{k.work_category || 'General'}</div>
                      {k.skills?.length > 0 && <div className="text-[11px] text-[#A3A3A3]">{k.skills.join(', ')}</div>}
                    </td>
                    <td className="py-2.5 px-3">
                      <Badge>{k.payment_type.replace(/_/g, ' ')}</Badge>
                    </td>
                    <td className="py-2.5 px-3 text-right text-white">
                      {formatPaise(k.default_rate_paise)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-white">{formatPaise(k.financials.totalEarnedPaise)}</td>
                    <td className="py-2.5 px-3 text-right text-[#22C55E]">{formatPaise(k.financials.totalPaidPaise)}</td>
                    <td className="py-2.5 px-3 text-right font-semibold text-[#F4A261]">
                      {formatPaise(k.financials.pendingBalancePaise)}
                    </td>
                    <td className="py-2.5 px-3">
                      <Badge tone={k.is_active ? 'success' : 'neutral'}>{k.is_active ? 'Active' : 'Inactive'}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Add Karigar / Crew Member">
        <form onSubmit={handleCreate} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Full Name *" required value={form.fullName} onChange={e => setForm({ ...form, fullName: e.target.value })} />
            <Input label="Mobile *" required value={form.mobile} onChange={e => setForm({ ...form, mobile: e.target.value })} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Work Category" value={form.workCategory} onChange={e => setForm({ ...form, workCategory: e.target.value })} placeholder="e.g., Sound Tech, Decor, Carpenter" />
            <Input label="Joining Date *" type="date" required value={form.joiningDate} onChange={e => setForm({ ...form, joiningDate: e.target.value })} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select label="Payment Type" value={form.paymentType} onChange={e => setForm({ ...form, paymentType: e.target.value })}>
              <option value="DAILY_WAGE">Daily Wage</option>
              <option value="FIXED_PER_ORDER">Fixed Per Order</option>
              <option value="CUSTOM">Custom Rate</option>
            </Select>
            <Input label="Default Rate (₹) *" type="number" step="0.01" required value={form.defaultRateInr} onChange={e => setForm({ ...form, defaultRateInr: e.target.value })} />
          </div>
          <Input label="Skills (comma separated)" value={form.skillsText} onChange={e => setForm({ ...form, skillsText: e.target.value })} placeholder="Audio Mixing, Truss, Stage Lighting" />
          <Input label="Address" value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} />
          <Textarea label="Notes" rows={2} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>Save Karigar</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
