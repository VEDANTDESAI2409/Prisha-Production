import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Receipt, Plus, Edit2, Paperclip, History, Trash2 } from 'lucide-react';
import { api, downloadFile } from '../lib/api';
import { buildExpenseSavePayload } from '../lib/expensePayloads';
import { useToast } from '../context/ToastContext';
import { formatDate, formatDateTime, formatPaise, paiseToInputInr, rupeesInputToPaise, todayIST } from '../lib/format';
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
  StatCard,
  Textarea,
} from '../components/ui/Primitives';

export function ExpensesPage() {
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [items, setItems] = useState<any[]>([]);
  const [totals, setTotals] = useState({ totalPaise: 0, orderTotalPaise: 0, overheadTotalPaise: 0 });
  const [orders, setOrders] = useState<any[]>([]);
  const [categories, setCategories] = useState<string[]>([
    'Material', 'Travel', 'Fuel', 'Food', 'Accommodation', 'Labour', 'Equipment', 'Maintenance', 'Other',
  ]);
  const [paymentMethods, setPaymentMethods] = useState<string[]>(['UPI', 'Cash', 'Bank Transfer', 'Card', 'Cheque']);

  const [scopeFilter, setScopeFilter] = useState('all');
  const [catFilter, setCatFilter] = useState('');
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingReceiptPath, setEditingReceiptPath] = useState<string | null>(null);
  const [removeReceipt, setRemoveReceipt] = useState(false);
  const [form, setForm] = useState({
    title: '',
    expenseDate: todayIST(),
    category: 'Travel',
    amountInr: '',
    paymentMethod: 'UPI',
    paidTo: '',
    orderId: '',
    description: '',
    editReason: '',
  });
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);

  const [auditTarget, setAuditTarget] = useState<any>(null);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<any>(null);
  const [deleting, setDeleting] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ scope: scopeFilter });
      if (catFilter) q.set('category', catFilter);
      const [expRes, ordRes, setRes] = await Promise.all([
        api.get(`/api/expenses?${q}`),
        api.get('/api/orders?limit=100'),
        api.get('/api/settings'),
      ]);
      setItems(expRes.expenses || []);
      setTotals(expRes.totals || { totalPaise: 0, orderTotalPaise: 0, overheadTotalPaise: 0 });
      setOrders(ordRes.orders || []);
      if (setRes.settings?.expenseCategories?.length) setCategories(setRes.settings.expenseCategories);
      if (setRes.settings?.paymentMethods?.length) setPaymentMethods(setRes.settings.paymentMethods);
    } catch (err: any) {
      showToast(err.message || 'Failed to load expenses', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (searchParams.get('new') === '1') {
      openNew();
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    load();
  }, [scopeFilter, catFilter]);

  const openNew = () => {
    setEditingId(null);
    setEditingReceiptPath(null);
    setRemoveReceipt(false);
    setReceiptFile(null);
    setForm({
      title: '',
      expenseDate: todayIST(),
      category: categories[0] || 'Travel',
      amountInr: '',
      paymentMethod: paymentMethods[0] || 'UPI',
      paidTo: '',
      orderId: '',
      description: '',
      editReason: '',
    });
    setModalOpen(true);
  };

  const openEdit = (exp: any) => {
    setEditingId(exp.id);
    setEditingReceiptPath(exp.receipt_path || null);
    setRemoveReceipt(false);
    setReceiptFile(null);
    setForm({
      title: exp.title,
      expenseDate: exp.expense_date,
      category: exp.category,
      amountInr: paiseToInputInr(exp.amount_paise),
      paymentMethod: exp.payment_method,
      paidTo: exp.paid_to,
      orderId: exp.order_id || '',
      description: exp.description || '',
      editReason: '',
    });
    setModalOpen(true);
  };

  const openAudit = async (exp: any) => {
    setAuditTarget(exp);
    setAuditLogs([]);
    setAuditLoading(true);
    try {
      const res = await api.get(`/api/expenses/${exp.id}/audit`);
      setAuditLogs(res.auditLogs || []);
    } catch (err: any) {
      showToast(err.message || 'Failed to load audit history', 'error');
    } finally {
      setAuditLoading(false);
    }
  };

  const confirmSoftDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(`/api/expenses/${deleteTarget.id}`);
      showToast(`Expense ${deleteTarget.expense_code} archived (audit trail preserved)`, 'info');
      setDeleteTarget(null);
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to delete expense', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const amountPaise = rupeesInputToPaise(form.amountInr);
      const req = buildExpenseSavePayload({
        editingId,
        form,
        amountPaise,
        receiptFile,
        removeReceipt,
      });
      if (req.method === 'PUT') {
        await api.put(req.path, req.body);
        showToast(
          receiptFile
            ? 'Expense & receipt updated (audit trail preserved)'
            : removeReceipt
            ? 'Expense updated and receipt detached (audit trail preserved)'
            : 'Expense updated (audit trail preserved)',
          'success'
        );
      } else {
        await api.post(req.path, req.body);
        showToast(receiptFile ? 'Expense & receipt recorded' : 'Expense recorded', 'success');
      }
      setModalOpen(false);
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to save expense', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Expenses"
        subtitle="Track order-linked expenses & general business overhead with immutable edit history"
        actions={
          <Button size="sm" onClick={openNew}>
            <Plus className="w-4 h-4" /> Add Expense
          </Button>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <StatCard label="Filtered Total Expenses" value={formatPaise(totals.totalPaise)} />
        <StatCard label="Order-Specific Expenses" value={formatPaise(totals.orderTotalPaise)} tone="accent" />
        <StatCard label="General Overhead Expenses" value={formatPaise(totals.overheadTotalPaise)} />
      </div>

      <Card className="p-3 flex flex-wrap items-center gap-3">
        <Select value={scopeFilter} onChange={e => setScopeFilter(e.target.value)} className="w-48 text-xs">
          <option value="all">All (Order + Overhead)</option>
          <option value="order">Order-Specific Only</option>
          <option value="overhead">Business Overhead Only</option>
        </Select>
        <Select value={catFilter} onChange={e => setCatFilter(e.target.value)} className="w-48 text-xs">
          <option value="">All Categories</option>
          {categories.map(c => <option key={c} value={c}>{c}</option>)}
        </Select>
      </Card>

      {loading ? (
        <LoadingState />
      ) : items.length === 0 ? (
        <EmptyState icon={Receipt} title="No expenses recorded" description="Record travel, fuel, food, studio rent, or material expenses." />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#383838] bg-[#1F1F1F] text-[#A3A3A3]">
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Expense Title</th>
                  <th className="py-2.5 px-3">Category</th>
                  <th className="py-2.5 px-3">Order / Overhead</th>
                  <th className="py-2.5 px-3">Paid To / Mode</th>
                  <th className="py-2.5 px-3 text-right">Amount</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#383838]">
                {items.map(ex => (
                  <tr key={ex.id} className="hover:bg-[#2D2D2D]/50">
                    <td className="py-2.5 px-3 text-white">{formatDate(ex.expense_date)}</td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-white">
                        {ex.title} <DemoBadge isDemo={ex.is_demo} />
                      </div>
                      <div className="text-[11px] text-[#737373] font-mono">{ex.expense_code}</div>
                    </td>
                    <td className="py-2.5 px-3"><Badge>{ex.category}</Badge></td>
                    <td className="py-2.5 px-3">
                      {ex.order_code ? (
                        <span className="text-[#F4A261] font-medium">{ex.order_code}</span>
                      ) : (
                        <Badge tone="neutral">General Overhead</Badge>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-[#A3A3A3]">{ex.paid_to} · {ex.payment_method}</td>
                    <td className="py-2.5 px-3 text-right font-semibold text-[#EF4444]">
                      {formatPaise(ex.amount_paise)}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        {ex.receipt_path && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await downloadFile(
                                  `/api/system/files/${encodeURIComponent(ex.receipt_path)}?download=1`,
                                  `${ex.expense_code || 'receipt'}-${ex.receipt_path}`
                                );
                              } catch (err: any) {
                                showToast(err.message || 'Failed to download receipt', 'error');
                              }
                            }}
                            title="View / Download Receipt"
                            className="text-[#F4A261] hover:text-white p-1 cursor-pointer"
                          >
                            <Paperclip className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openAudit(ex)}
                          title="View Audit History"
                          className="text-[#A3A3A3] hover:text-white p-1 cursor-pointer"
                        >
                          <History className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEdit(ex)}
                          title="Edit Expense"
                          className="text-[#A3A3A3] hover:text-white p-1 cursor-pointer"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(ex)}
                          title="Archive / Soft Delete Expense"
                          className="text-[#A3A3A3] hover:text-[#EF4444] p-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editingId ? 'Edit Expense' : 'Record Expense'}>
        <form onSubmit={handleSave} className="space-y-3">
          <Input label="Expense Title *" required value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="e.g., Tempo Freight to Venue" />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Expense Date *" type="date" required value={form.expenseDate} onChange={e => setForm({ ...form, expenseDate: e.target.value })} />
            <Select label="Category *" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}>
              {categories.map(c => <option key={c} value={c}>{c}</option>)}
            </Select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Amount (₹) *" type="number" step="0.01" min="0.01" required value={form.amountInr} onChange={e => setForm({ ...form, amountInr: e.target.value })} />
            <Select label="Payment Method" value={form.paymentMethod} onChange={e => setForm({ ...form, paymentMethod: e.target.value })}>
              {paymentMethods.map(m => <option key={m} value={m}>{m}</option>)}
            </Select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Paid To *" required value={form.paidTo} onChange={e => setForm({ ...form, paidTo: e.target.value })} placeholder="Vendor / Driver / Shop" />
            <Select label="Link to Order (Optional)" value={form.orderId} onChange={e => setForm({ ...form, orderId: e.target.value })}>
              <option value="">General Business Overhead</option>
              {orders.map(o => <option key={o.id} value={o.id}>{o.order_code} · {o.title}</option>)}
            </Select>
          </div>
          <Textarea label="Description / Details" rows={2} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
          <label className="block text-xs text-[#A3A3A3]">
            {editingId ? 'Replace / Attach Receipt (Optional — Image / PDF)' : 'Receipt Attachment (Optional — Image / PDF)'}
            <input
              type="file"
              accept="image/*,.pdf"
              onChange={e => {
                const selected = e.target.files?.[0] || null;
                setReceiptFile(selected);
                if (selected) setRemoveReceipt(false);
              }}
              className="mt-1 block text-xs text-white"
            />
          </label>
          {editingId && editingReceiptPath && !removeReceipt && (
            <div className="text-xs flex flex-wrap items-center gap-2 text-[#A3A3A3]">
              <Paperclip className="w-3.5 h-3.5 text-[#F4A261]" />
              <span>Attached Receipt:</span>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await downloadFile(
                      `/api/system/files/${encodeURIComponent(editingReceiptPath)}?download=1`,
                      editingReceiptPath
                    );
                  } catch (err: any) {
                    showToast(err.message || 'Failed to download receipt', 'error');
                  }
                }}
                className="text-[#F4A261] hover:underline font-medium cursor-pointer"
              >
                Download Receipt
              </button>
              <button
                type="button"
                onClick={() => {
                  setReceiptFile(null);
                  setRemoveReceipt(true);
                }}
                className="text-[#EF4444] hover:underline font-medium cursor-pointer ml-2"
              >
                Remove Receipt
              </button>
            </div>
          )}
          {editingId && removeReceipt && (
            <div className="text-xs flex items-center gap-2 text-[#F4A261]">
              <span>Receipt will be detached from this expense on save (audit history preserved).</span>
              <button
                type="button"
                onClick={() => setRemoveReceipt(false)}
                className="text-white underline cursor-pointer"
              >
                Undo
              </button>
            </div>
          )}
          {editingId && (
            <Input label="Reason for Edit (Audit Log)" value={form.editReason} onChange={e => setForm({ ...form, editReason: e.target.value })} placeholder="Why was this expense adjusted?" />
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>Save Expense</Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(auditTarget)}
        onClose={() => setAuditTarget(null)}
        title={`Expense Audit History${auditTarget ? ` — ${auditTarget.expense_code}` : ''}`}
        subtitle={auditTarget?.title}
        maxWidth="max-w-xl"
      >
        {auditLoading ? (
          <LoadingState message="Loading audit history..." />
        ) : auditLogs.length === 0 ? (
          <p className="text-xs text-[#A3A3A3] py-6 text-center">
            No edits or adjustments have been recorded for this expense. Original values are intact.
          </p>
        ) : (
          <div className="space-y-3 text-xs">
            {auditLogs.map(log => {
              let prev: any = null;
              let next: any = null;
              try { prev = JSON.parse(log.previous_json); } catch {}
              try { next = JSON.parse(log.new_json); } catch {}
              return (
                <div key={log.id} className="p-3 rounded-lg bg-[#171717] border border-[#383838] space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-white">{log.reason || 'Updated expense'}</span>
                    <span className="text-[11px] text-[#A3A3A3]">
                      {formatDateTime(log.created_at)}{log.admin_name ? ` · ${log.admin_name}` : ''}
                    </span>
                  </div>
                  {prev && next && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11px] text-[#A3A3A3]">
                      <div className="p-2 rounded bg-[#242424] border border-[#383838]">
                        <div className="text-[#737373] uppercase text-[10px] mb-0.5">Before</div>
                        <div className="text-white font-medium">{prev.title}</div>
                        <div>{prev.category} · {formatPaise(prev.amount_paise)} · {formatDate(prev.expense_date)}</div>
                        <div>Paid to: {prev.paid_to} ({prev.payment_method})</div>
                      </div>
                      <div className="p-2 rounded bg-[#242424] border border-[#383838]">
                        <div className="text-[#F4A261] uppercase text-[10px] mb-0.5">After</div>
                        <div className="text-white font-medium">{next.title}</div>
                        <div>
                          {next.category} · {formatPaise(next.amount_paise)} · {formatDate(next.expense_date)}
                          {next.is_deleted ? ' · [ARCHIVED]' : ''}
                        </div>
                        <div>Paid to: {next.paid_to} ({next.payment_method})</div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Archive Expense?"
        subtitle="Soft-delete excludes this expense from active totals while preserving immutable audit logs."
      >
        {deleteTarget && (
          <div className="space-y-4 text-xs">
            <div className="p-3 rounded-lg bg-[#171717] border border-[#383838] space-y-1">
              <div className="text-sm font-semibold text-white">{deleteTarget.title}</div>
              <div className="text-[#A3A3A3]">
                {deleteTarget.expense_code} · {deleteTarget.category} · {formatDate(deleteTarget.expense_date)} ·{' '}
                <strong className="text-[#EF4444]">{formatPaise(deleteTarget.amount_paise)}</strong>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setDeleteTarget(null)}>Cancel</Button>
              <Button type="button" variant="danger" loading={deleting} onClick={confirmSoftDelete}>
                <Trash2 className="w-3.5 h-3.5" /> Archive Expense
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
