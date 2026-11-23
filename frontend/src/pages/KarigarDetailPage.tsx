import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Edit2 } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { formatDate, formatPaise, paiseToInputInr, rupeesInputToPaise } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  Input,
  LoadingState,
  Modal,
  PageHeader,
  Select,
  StatCard,
  StatusBadge,
  Textarea,
} from '../components/ui/Primitives';

export function KarigarDetailPage() {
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
      const res = await api.get(`/api/karigars/${id}`);
      setData(res);
      setForm({
        fullName: res.karigar.full_name,
        mobile: res.karigar.mobile,
        workCategory: res.karigar.work_category || '',
        skillsText: (res.karigar.skills || []).join(', '),
        joiningDate: res.karigar.joining_date,
        paymentType: res.karigar.payment_type,
        defaultRateInr: paiseToInputInr(res.karigar.default_rate_paise),
        address: res.karigar.address || '',
        notes: res.karigar.notes || '',
      });
    } catch (err: any) {
      showToast(err.message || 'Karigar not found', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [id]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.put(`/api/karigars/${id}`, {
        fullName: form.fullName,
        mobile: form.mobile,
        workCategory: form.workCategory || undefined,
        skills: String(form.skillsText || '').split(',').map(s => s.trim()).filter(Boolean),
        joiningDate: form.joiningDate,
        paymentType: form.paymentType,
        defaultRatePaise: rupeesInputToPaise(form.defaultRateInr),
        address: form.address || undefined,
        notes: form.notes || undefined,
      });
      showToast('Karigar updated', 'success');
      setEditOpen(false);
      load();
    } catch (err: any) {
      showToast(err.message || 'Update failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async () => {
    try {
      const next = !data.karigar.is_active;
      await api.patch(`/api/karigars/${id}/status`, { isActive: next });
      showToast(next ? 'Karigar activated' : 'Karigar deactivated', 'info');
      load();
    } catch (err: any) {
      showToast(err.message || 'Status update failed', 'error');
    }
  };

  if (loading) return <LoadingState />;
  if (!data) return null;

  const { karigar, financials, assignments, attendance, payments } = data;
  const fixedCustomEarnedPaise =
    Number(financials.fixedOrderEarnedPaise || 0) + Number(financials.customEarnedPaise || 0);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Button variant="ghost" size="sm" onClick={() => navigate('/karigars')}>
          <ArrowLeft className="w-4 h-4" /> Back to Karigars
        </Button>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={() => setEditOpen(true)}>
            <Edit2 className="w-3.5 h-3.5" /> Edit Profile
          </Button>
          <Button variant={karigar.is_active ? 'danger' : 'primary'} size="sm" onClick={toggleActive}>
            {karigar.is_active ? 'Deactivate' : 'Reactivate'}
          </Button>
        </div>
      </div>

      <PageHeader
        title={karigar.full_name}
        subtitle={`${karigar.karigar_code} · ${karigar.work_category || karigar.payment_type} · ${karigar.mobile}`}
      />

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <StatCard label="Attendance Wages" value={formatPaise(financials.attendanceEarnedPaise)} />
        <StatCard label="Fixed / Custom Wages" value={formatPaise(fixedCustomEarnedPaise)} />
        <StatCard label="Total Accrued" value={formatPaise(financials.totalEarnedPaise)} />
        <StatCard label="Total Paid" value={formatPaise(financials.totalPaidPaise)} tone="success" />
        <StatCard label="Net Balance Due" value={formatPaise(financials.pendingBalancePaise)} tone="accent" />
      </div>

      {financials.formulaDescription && (
        <Card className="p-3 text-xs text-[#A3A3A3]">
          <strong className="text-white">Transparent Wage Formula:</strong> {financials.formulaDescription}
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-4 space-y-2">
          <h3 className="text-sm font-semibold text-white">Order Assignments ({assignments.length})</h3>
          {assignments.length === 0 ? (
            <p className="text-xs text-[#737373]">No order assignments.</p>
          ) : (
            <div className="divide-y divide-[#383838] text-xs">
              {assignments.map((a: any) => (
                <div key={a.id} className="py-2 flex items-center justify-between">
                  <div>
                    <Link to={`/orders/${a.order_id}`} className="text-[#F4A261] hover:underline font-medium">
                      {a.order_code} · {a.order_title}
                    </Link>
                    <div className="text-[#A3A3A3]">{a.work_description} · {a.payment_type}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-white font-semibold">{formatPaise(a.agreed_rate_paise)}</div>
                    <StatusBadge status={a.work_status || a.order_status} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-4 space-y-2">
          <h3 className="text-sm font-semibold text-white">Salary & Advance Payments ({payments.length})</h3>
          {payments.length === 0 ? (
            <p className="text-xs text-[#737373]">No salary payouts recorded.</p>
          ) : (
            <div className="divide-y divide-[#383838] text-xs">
              {payments.map((p: any) => (
                <div key={p.id} className="py-2 flex items-center justify-between">
                  <div>
                    <div className="text-white font-medium">{p.payment_kind} · {p.payment_method}</div>
                    <div className="text-[#A3A3A3]">{formatDate(p.payment_date)} {p.order_code ? `· ${p.order_code}` : ''}</div>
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
        <h3 className="text-sm font-semibold text-white">Recent Attendance Logs ({attendance.length})</h3>
        {attendance.length === 0 ? (
          <p className="text-xs text-[#737373]">No attendance records.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#383838] text-[#A3A3A3]">
                  <th className="py-2 px-2">Date</th>
                  <th className="py-2 px-2">Status</th>
                  <th className="py-2 px-2">Linked Order</th>
                  <th className="py-2 px-2 text-right">Wage Accrued</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#383838]">
                {attendance.map((att: any) => (
                  <tr key={att.id}>
                    <td className="py-2 px-2 text-white">{formatDate(att.attendance_date)}</td>
                    <td className="py-2 px-2"><Badge>{att.status}</Badge></td>
                    <td className="py-2 px-2 text-[#A3A3A3]">{att.order_code || 'General'}</td>
                    <td className="py-2 px-2 text-right font-semibold text-white">{formatPaise(att.earned_paise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={editOpen} onClose={() => setEditOpen(false)} title="Edit Karigar Profile">
        <form onSubmit={handleSave} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Full Name *" required value={form.fullName} onChange={e => setForm({ ...form, fullName: e.target.value })} />
            <Input label="Mobile *" required value={form.mobile} onChange={e => setForm({ ...form, mobile: e.target.value })} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Work Category" value={form.workCategory} onChange={e => setForm({ ...form, workCategory: e.target.value })} />
            <Input label="Joining Date *" type="date" required value={form.joiningDate} onChange={e => setForm({ ...form, joiningDate: e.target.value })} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select label="Payment Type" value={form.paymentType} onChange={e => setForm({ ...form, paymentType: e.target.value })}>
              <option value="DAILY_WAGE">Daily Wage</option>
              <option value="FIXED_PER_ORDER">Fixed Per Order</option>
              <option value="CUSTOM">Custom Rate</option>
            </Select>
            <Input label="Default Rate (₹)" type="number" step="0.01" value={form.defaultRateInr} onChange={e => setForm({ ...form, defaultRateInr: e.target.value })} />
          </div>
          <Input label="Skills (comma separated)" value={form.skillsText} onChange={e => setForm({ ...form, skillsText: e.target.value })} />
          <Input label="Address" value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} />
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
