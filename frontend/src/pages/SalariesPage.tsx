import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, RotateCcw, Wallet } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { formatDate, formatPaise, rupeesInputToPaise, todayIST } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  LoadingState,
  Modal,
  PageHeader,
  Select,
  StatCard,
  Textarea,
} from '../components/ui/Primitives';

export function SalariesPage() {
  const { showToast } = useToast();
  const [summaries, setSummaries] = useState<any[]>([]);
  const [payouts, setPayouts] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<string[]>(['UPI', 'Cash', 'Bank Transfer', 'Cheque']);
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    karigarId: '',
    orderId: '',
    paymentDate: todayIST(),
    amountInr: '',
    paymentKind: 'PARTIAL',
    paymentMethod: 'UPI',
    referenceNumber: '',
    notes: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const [payRes, ordRes, setRes] = await Promise.all([
        api.get('/api/payments/karigar'),
        api.get('/api/orders?limit=100'),
        api.get('/api/settings'),
      ]);
      setSummaries(payRes.salarySummaries || []);
      setPayouts(payRes.payouts || []);
      setOrders(ordRes.orders || []);
      if (setRes.settings?.paymentMethods?.length) setPaymentMethods(setRes.settings.paymentMethods);
    } catch (err: any) {
      showToast(err.message || 'Failed to load salary records', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post('/api/payments/karigar', {
        karigarId: form.karigarId,
        orderId: form.orderId || null,
        paymentDate: form.paymentDate,
        amountPaise: rupeesInputToPaise(form.amountInr),
        paymentKind: form.paymentKind,
        paymentMethod: form.paymentMethod,
        referenceNumber: form.referenceNumber || null,
        notes: form.notes || null,
        idempotencyKey: `${form.karigarId}-${form.paymentDate}-${form.amountInr}-${Date.now()}`,
      });
      showToast('Karigar payout recorded', 'success');
      setModalOpen(false);
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to record payment', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleReverse = async (id: string) => {
    const reason = window.prompt('Reason for reversing this salary payout (audit record will be preserved):');
    if (!reason || reason.trim().length < 3) return;
    try {
      await api.post(`/api/payments/karigar/${id}/reverse`, { reason: reason.trim() });
      showToast('Payout marked reversed in audit ledger', 'info');
      load();
    } catch (err: any) {
      showToast(err.message || 'Reversal failed', 'error');
    }
  };

  const totalAccrued = summaries.reduce((s, k) => s + Number(k.totalEarnedPaise || 0), 0);
  const totalPaid = summaries.reduce((s, k) => s + Number(k.totalPaidPaise || 0), 0);
  const totalPending = summaries.reduce((s, k) => s + Math.max(0, Number(k.pendingBalancePaise || 0)), 0);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Karigar Salaries & Payouts"
        subtitle="Accrued attendance/fixed wages vs advances & payouts (recorded cleanly without double-counting P&L expenses)"
        actions={
          <Button size="sm" onClick={() => setModalOpen(true)}>
            <Plus className="w-4 h-4" /> Pay Salary / Advance
          </Button>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <StatCard label="Total Accrued Labour" value={formatPaise(totalAccrued)} />
        <StatCard label="Total Paid Out" value={formatPaise(totalPaid)} tone="success" />
        <StatCard label="Pending Salary Balance" value={formatPaise(totalPending)} tone="accent" />
      </div>

      {loading ? (
        <LoadingState />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card className="p-4 space-y-3">
            <h3 className="text-sm font-semibold text-white">Karigar Wage Balances</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#383838] text-[#A3A3A3]">
                    <th className="py-2 px-2">Karigar</th>
                    <th className="py-2 px-2 text-right">Earned</th>
                    <th className="py-2 px-2 text-right">Paid</th>
                    <th className="py-2 px-2 text-right">Balance</th>
                    <th className="py-2 px-2 text-right">Pay</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#383838]">
                  {summaries.map(k => (
                    <tr key={k.karigarId}>
                      <td className="py-2 px-2">
                        <Link to={`/karigars/${k.karigarId}`} className="text-white hover:text-[#F4A261] font-medium">
                          {k.fullName}
                        </Link>
                        <div className="text-[11px] text-[#737373]">{k.karigarCode} · {k.paymentType}</div>
                      </td>
                      <td className="py-2 px-2 text-right text-white">{formatPaise(k.totalEarnedPaise)}</td>
                      <td className="py-2 px-2 text-right text-[#22C55E]">{formatPaise(k.totalPaidPaise)}</td>
                      <td className="py-2 px-2 text-right font-semibold text-[#F4A261]">
                        {formatPaise(k.pendingBalancePaise)}
                      </td>
                      <td className="py-2 px-2 text-right">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setForm({
                              karigarId: k.karigarId,
                              orderId: '',
                              paymentDate: todayIST(),
                              amountInr:
                                k.pendingBalancePaise > 0
                                  ? (k.pendingBalancePaise / 100).toFixed(2)
                                  : '',
                              paymentKind: 'FULL',
                              paymentMethod: 'UPI',
                              referenceNumber: '',
                              notes: '',
                            });
                            setModalOpen(true);
                          }}
                        >
                          Pay
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card className="p-4 space-y-3">
            <h3 className="text-sm font-semibold text-white">Immutable Payout History ({payouts.length})</h3>
            {payouts.length === 0 ? (
              <EmptyState icon={Wallet} title="No payouts recorded yet" description="Record advances or salary settlements here." />
            ) : (
              <div className="divide-y divide-[#383838] text-xs max-h-[500px] overflow-y-auto">
                {payouts.map(p => (
                  <div key={p.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-white">
                        {p.karigar_name} · <Badge>{p.payment_kind}</Badge>{' '}
                        {p.is_reversed ? <Badge tone="danger">REVERSED</Badge> : null}
                      </div>
                      <div className="text-[#A3A3A3]">
                        {formatDate(p.payment_date)} · {p.payment_method}
                        {p.order_code ? ` · ${p.order_code}` : ''}
                        {p.reference_number ? ` · Ref: ${p.reference_number}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`font-semibold ${p.is_reversed ? 'line-through text-[#737373]' : 'text-[#22C55E]'}`}>
                        {formatPaise(p.amount_paise)}
                      </span>
                      {!p.is_reversed && (
                        <button
                          onClick={() => handleReverse(p.id)}
                          className="text-[#A3A3A3] hover:text-[#EF4444]"
                          title="Mark reversed"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Record Karigar Salary / Advance">
        <form onSubmit={handleRecord} className="space-y-3">
          <Select label="Karigar / Crew *" required value={form.karigarId} onChange={e => setForm({ ...form, karigarId: e.target.value })}>
            <option value="">Select Karigar...</option>
            {summaries.map(k => (
              <option key={k.karigarId} value={k.karigarId}>
                {k.fullName} (Pending: {formatPaise(k.pendingBalancePaise)})
              </option>
            ))}
          </Select>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Amount (₹) *" type="number" step="0.01" min="0.01" required value={form.amountInr} onChange={e => setForm({ ...form, amountInr: e.target.value })} />
            <Input label="Payment Date *" type="date" required value={form.paymentDate} onChange={e => setForm({ ...form, paymentDate: e.target.value })} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select label="Payment Kind" value={form.paymentKind} onChange={e => setForm({ ...form, paymentKind: e.target.value })}>
              <option value="ADVANCE">Advance</option>
              <option value="PARTIAL">Partial Settlement</option>
              <option value="FULL">Full Settlement</option>
              <option value="ADJUSTMENT">Adjustment</option>
            </Select>
            <Select label="Payment Method" value={form.paymentMethod} onChange={e => setForm({ ...form, paymentMethod: e.target.value })}>
              {paymentMethods.map(m => <option key={m} value={m}>{m}</option>)}
            </Select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select label="Link Order (Optional)" value={form.orderId} onChange={e => setForm({ ...form, orderId: e.target.value })}>
              <option value="">General Ledger</option>
              {orders.map(o => <option key={o.id} value={o.id}>{o.order_code} · {o.title}</option>)}
            </Select>
            <Input label="UTR / Reference No." value={form.referenceNumber} onChange={e => setForm({ ...form, referenceNumber: e.target.value })} />
          </div>
          <Textarea label="Notes" rows={2} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>Record Payout</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
