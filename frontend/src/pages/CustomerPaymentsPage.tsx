import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CreditCard, Plus, RotateCcw } from 'lucide-react';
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

export function CustomerPaymentsPage() {
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [payments, setPayments] = useState<any[]>([]);
  const [pendingOrders, setPendingOrders] = useState<any[]>([]);
  const [totalCollectedPaise, setTotalCollectedPaise] = useState(0);
  const [orders, setOrders] = useState<any[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<string[]>(['UPI', 'Cash', 'Bank Transfer', 'Card', 'Cheque']);
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    orderId: '',
    paymentDate: todayIST(),
    amountInr: '',
    paymentKind: 'ADVANCE',
    paymentMethod: 'UPI',
    transactionRef: '',
    notes: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const [payRes, ordRes, setRes] = await Promise.all([
        api.get('/api/payments/customer'),
        api.get('/api/orders?limit=100'),
        api.get('/api/settings'),
      ]);
      setPayments(payRes.payments || []);
      setPendingOrders(payRes.pendingOrders || []);
      setTotalCollectedPaise(payRes.totalCollectedPaise || 0);
      setOrders(ordRes.orders || []);
      if (setRes.settings?.paymentMethods?.length) setPaymentMethods(setRes.settings.paymentMethods);
    } catch (err: any) {
      showToast(err.message || 'Failed to load payments', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setForm({
        orderId: '',
        paymentDate: todayIST(),
        amountInr: '',
        paymentKind: 'ADVANCE',
        paymentMethod: paymentMethods[0] || 'UPI',
        transactionRef: '',
        notes: '',
      });
      setModalOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    load();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post('/api/payments/customer', {
        orderId: form.orderId,
        paymentDate: form.paymentDate,
        amountPaise: rupeesInputToPaise(form.amountInr),
        paymentKind: form.paymentKind,
        paymentMethod: form.paymentMethod,
        transactionRef: form.transactionRef || null,
        notes: form.notes || null,
        idempotencyKey: `${form.orderId}-${form.paymentDate}-${form.amountInr}-${Date.now()}`,
      });
      showToast('Customer payment recorded', 'success');
      setModalOpen(false);
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to record payment', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleReverse = async (id: string) => {
    const reason = window.prompt('Reason for reversing this customer payment (audit trail will be preserved):');
    if (!reason || reason.trim().length < 3) return;
    try {
      await api.post(`/api/payments/customer/${id}/reverse`, { reason: reason.trim() });
      showToast('Payment reversed in audit ledger', 'info');
      load();
    } catch (err: any) {
      showToast(err.message || 'Reversal failed', 'error');
    }
  };

  const totalReceivable = pendingOrders.reduce((s, o) => s + Number(o.pending_paise || 0), 0);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Customer Payments & Receivables"
        subtitle="Optional advances, partial & final receipts stored as immutable auditable transactions"
        actions={
          <Button size="sm" onClick={() => setModalOpen(true)}>
            <Plus className="w-4 h-4" /> Record Payment
          </Button>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <StatCard label="Total Cash Collected" value={formatPaise(totalCollectedPaise)} tone="success" />
        <StatCard label="Pending Customer Receivables" value={formatPaise(totalReceivable)} tone="accent" />
        <StatCard label="Orders with Pending Balance" value={pendingOrders.length} />
      </div>

      {loading ? (
        <LoadingState />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card className="p-4 space-y-3">
            <h3 className="text-sm font-semibold text-white">Pending Receivables ({pendingOrders.length})</h3>
            {pendingOrders.length === 0 ? (
              <p className="text-xs text-[#737373]">All active orders are fully collected.</p>
            ) : (
              <div className="divide-y divide-[#383838] text-xs max-h-[480px] overflow-y-auto">
                {pendingOrders.map(o => (
                  <div key={o.order_id} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <Link to={`/orders/${o.order_id}`} className="text-[#F4A261] hover:underline font-medium">
                        {o.order_code} · {o.title}
                      </Link>
                      <div className="text-[#A3A3A3]">
                        {o.customer_name_snapshot} · Agreed: {formatPaise(o.agreed_total_paise)} · Paid: {formatPaise(o.received_paise)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[#F4A261]">{formatPaise(o.pending_paise)}</span>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setForm({
                            orderId: o.order_id,
                            paymentDate: todayIST(),
                            amountInr: (Number(o.pending_paise) / 100).toFixed(2),
                            paymentKind: 'FINAL',
                            paymentMethod: 'UPI',
                            transactionRef: '',
                            notes: '',
                          });
                          setModalOpen(true);
                        }}
                      >
                        Collect
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card className="p-4 space-y-3">
            <h3 className="text-sm font-semibold text-white">Payment Ledger ({payments.length})</h3>
            {payments.length === 0 ? (
              <EmptyState icon={CreditCard} title="No customer payments recorded" description="Record advances or order payments here." />
            ) : (
              <div className="divide-y divide-[#383838] text-xs max-h-[480px] overflow-y-auto">
                {payments.map(p => (
                  <div key={p.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-white">
                        {p.customer_name} · <Badge>{p.payment_kind}</Badge>{' '}
                        {p.is_reversed ? <Badge tone="danger">REVERSED</Badge> : null}
                      </div>
                      <div className="text-[#A3A3A3]">
                        {p.order_code || 'Order'} · {formatDate(p.payment_date)} · {p.payment_method}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`font-semibold ${p.is_reversed ? 'line-through text-[#737373]' : 'text-[#22C55E]'}`}>
                        {formatPaise(p.amount_paise)}
                      </span>
                      {!p.is_reversed && (
                        <button onClick={() => handleReverse(p.id)} className="text-[#A3A3A3] hover:text-[#EF4444]" title="Mark reversed">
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

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Record Customer Payment">
        <form onSubmit={handleCreate} className="space-y-3">
          <Select label="Order *" required value={form.orderId} onChange={e => setForm({ ...form, orderId: e.target.value })}>
            <option value="">Select Order...</option>
            {orders.filter(o => o.status !== 'CANCELLED').map(o => (
              <option key={o.id} value={o.id}>
                {o.order_code} · {o.customer_name_snapshot} (Due: {formatPaise(o.pending_paise)})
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
              <option value="PARTIAL">Partial</option>
              <option value="FINAL">Final Settlement</option>
              <option value="REFUND">Refund</option>
            </Select>
            <Select label="Payment Method" value={form.paymentMethod} onChange={e => setForm({ ...form, paymentMethod: e.target.value })}>
              {paymentMethods.map(m => <option key={m} value={m}>{m}</option>)}
            </Select>
          </div>
          <Input label="Reference / UTR Number" value={form.transactionRef} onChange={e => setForm({ ...form, transactionRef: e.target.value })} />
          <Textarea label="Notes" rows={2} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>Record Receipt</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
