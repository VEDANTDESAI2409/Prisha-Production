import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Edit,
  Copy,
  Ban,
  Plus,
  Upload,
  Trash2,
  Download,
  ExternalLink,
  CheckCircle2,
  Package,
  MonitorSpeaker,
  Hammer,
  Wallet,
  ReceiptIndianRupee,
  TrendingUp,
} from 'lucide-react';
import { api, downloadFile } from '../lib/api';
import { useToast } from '../context/ToastContext';
import {
  formatDateShort,
  formatDateTimeIST,
  formatINR,
  ORDER_SOURCE_LABELS,
  ORDER_STATUS_FLOW,
  ORDER_STATUS_LABELS,
  PAYMENT_TYPE_LABELS,
  rupeesInputToPaise,
  todayIST,
} from '../lib/format';
import {
  Badge,
  Button,
  Card,
  DemoBadge,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  OrderTypeBadge,
  Select,
  StatCard,
  StatusBadge,
  Textarea,
} from '../components/ui/Primitives';

const TABS = [
  { id: 'overview', label: '1. Overview' },
  { id: 'customer', label: '2. Customer' },
  { id: 'items', label: '3. Items / Services' },
  { id: 'materials', label: '4. Materials' },
  { id: 'karigars', label: '5. Karigars / Crew' },
  { id: 'progress', label: '6. Work Progress' },
  { id: 'attendance', label: '7. Attendance' },
  { id: 'expenses', label: '8. Expenses' },
  { id: 'salary', label: '9. Salary' },
  { id: 'payments', label: '10. Customer Payments' },
  { id: 'pnl', label: '11. Profit & Loss' },
  { id: 'attachments', label: '12. Attachments' },
  { id: 'activity', label: '13. Activity History' },
] as const;

export function OrderDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { showToast } = useToast();

  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState<any>(null);

  // Reference lists for modals
  const [allKarigars, setAllKarigars] = useState<any[]>([]);
  const [allMaterials, setAllMaterials] = useState<any[]>([]);
  const [allEquipment, setAllEquipment] = useState<any[]>([]);
  const [settings, setSettings] = useState<any>(null);

  // Modals state
  const [cancelModal, setCancelModal] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [statusTarget, setStatusTarget] = useState('');

  const [paymentModal, setPaymentModal] = useState(false);
  const [payKind, setPayKind] = useState<'ADVANCE' | 'PARTIAL' | 'FINAL' | 'REFUND'>('PARTIAL');
  const [payAmountInr, setPayAmountInr] = useState('');
  const [payDate, setPayDate] = useState(todayIST());
  const [payMethod, setPayMethod] = useState('UPI');
  const [payRef, setPayRef] = useState('');
  const [payNotes, setPayNotes] = useState('');

  const [matModal, setMatModal] = useState(false);
  const [matId, setMatId] = useState('');
  const [matType, setMatType] = useState<'ISSUED' | 'CONSUMED' | 'RETURNED_UNUSED' | 'DAMAGED' | 'LOST'>('ISSUED');
  const [matQty, setMatQty] = useState('1');
  const [matPerson, setMatPerson] = useState('');
  const [matNotes, setMatNotes] = useState('');

  const [eqModal, setEqModal] = useState(false);
  const [eqId, setEqId] = useState('');
  const [eqMoveType, setEqMoveType] = useState<'ISSUE' | 'RETURN'>('ISSUE');
  const [eqQty, setEqQty] = useState('1');
  const [eqCondition, setEqCondition] = useState<'GOOD' | 'MINOR_WEAR' | 'DAMAGED' | 'LOST'>('GOOD');
  const [eqPerson, setEqPerson] = useState('');

  const [assignModal, setAssignModal] = useState(false);
  const [assignKarigarId, setAssignKarigarId] = useState('');
  const [assignWorkDesc, setAssignWorkDesc] = useState('');
  const [assignPayType, setAssignPayType] = useState<'DAILY_WAGE' | 'FIXED_PER_ORDER' | 'CUSTOM'>('FIXED_PER_ORDER');
  const [assignRateInr, setAssignRateInr] = useState('');
  const [assignDueDate, setAssignDueDate] = useState('');

  const [taskModal, setTaskModal] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskKarigarId, setTaskKarigarId] = useState('');
  const [taskDue, setTaskDue] = useState('');
  const [taskDesc, setTaskDesc] = useState('');

  const [expModal, setExpModal] = useState(false);
  const [expTitle, setExpTitle] = useState('');
  const [expCat, setExpCat] = useState('Travel');
  const [expAmtInr, setExpAmtInr] = useState('');
  const [expPaidTo, setExpPaidTo] = useState('');
  const [expMethod, setExpMethod] = useState('Cash');
  const [expDate, setExpDate] = useState(todayIST());

  const [salaryModal, setSalaryModal] = useState(false);
  const [salKarigarId, setSalKarigarId] = useState('');
  const [salKind, setSalKind] = useState<'ADVANCE' | 'PARTIAL' | 'FULL'>('PARTIAL');
  const [salAmtInr, setSalAmtInr] = useState('');
  const [salMethod, setSalMethod] = useState('UPI');
  const [salRef, setSalRef] = useState('');

  const [attModal, setAttModal] = useState(false);
  const [attDate, setAttDate] = useState(todayIST());
  const [attKarigarId, setAttKarigarId] = useState('');
  const [attStatus, setAttStatus] = useState<'PRESENT' | 'HALF_DAY' | 'ABSENT' | 'LEAVE'>('PRESENT');

  const [uploadingFile, setUploadingFile] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError('');
    try {
      const [ordRes, kRes, mRes, eqRes, sRes] = await Promise.all([
        api.get(`/api/orders/${id}`),
        api.get('/api/karigars', { status: 'active' }),
        api.get('/api/materials'),
        api.get('/api/equipment'),
        api.get('/api/settings'),
      ]);
      setData(ordRes);
      setAllKarigars(kRes.karigars || []);
      setAllMaterials(mRes.materials || []);
      setAllEquipment(eqRes.equipment || []);
      setSettings(sRes.settings);
      setStatusTarget(ordRes.order.status);
    } catch (err: any) {
      setError(err.message || 'Failed to load order workspace');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  const handleStatusChange = async (newStatus: string) => {
    if (newStatus === 'CANCELLED') {
      setCancelModal(true);
      return;
    }
    try {
      await api.post(`/api/orders/${id}/status`, { status: newStatus });
      showToast(`Order status changed to ${ORDER_STATUS_LABELS[newStatus]}`, 'success');
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to update status', 'error');
    }
  };

  const handleConfirmCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post(`/api/orders/${id}/status`, { status: 'CANCELLED', cancelReason });
      setCancelModal(false);
      setCancelReason('');
      showToast('Order cancelled; financial & movement history preserved', 'warning');
      load();
    } catch (err: any) {
      showToast(err.message || 'Cancellation failed', 'error');
    }
  };

  const handleDuplicate = async () => {
    try {
      const res = await api.post(`/api/orders/${id}/duplicate`);
      showToast(`Duplicated as ${res.order.order_code}`, 'success');
      navigate(`/orders/${res.order.id}`);
    } catch (err: any) {
      showToast(err.message || 'Duplicate failed', 'error');
    }
  };

  const submitCustomerPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/payments/customer', {
        orderId: id,
        paymentKind: payKind,
        amountPaise: rupeesInputToPaise(payAmountInr),
        paymentDate: payDate,
        paymentMethod: payMethod,
        transactionRef: payRef || null,
        notes: payNotes || null,
        idempotencyKey: `cpay-${id}-${Date.now()}`,
      });
      setPaymentModal(false);
      setPayAmountInr('');
      setPayRef('');
      setPayNotes('');
      showToast('Customer payment recorded', 'success');
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to record payment', 'error');
    }
  };

  const reverseCustomerPayment = async (paymentId: string) => {
    const reason = window.prompt('Enter reason for reversing this payment (audit trail):');
    if (!reason || reason.trim().length < 3) return;
    try {
      await api.post(`/api/payments/customer/${paymentId}/reverse`, { reason });
      showToast('Payment reversed in ledger', 'warning');
      load();
    } catch (err: any) {
      showToast(err.message || 'Reversal failed', 'error');
    }
  };

  const submitMaterialMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/materials/movements', {
        materialId: matId,
        orderId: id,
        movementType: matType,
        quantity: Number(matQty),
        movementDate: todayIST(),
        personName: matPerson || 'Workshop Crew',
        notes: matNotes || null,
      });
      setMatModal(false);
      setMatNotes('');
      showToast(`Material ${matType} recorded`, 'success');
      load();
    } catch (err: any) {
      showToast(err.message || 'Material movement failed', 'error');
    }
  };

  const submitEquipmentMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/equipment/movements', {
        equipmentId: eqId,
        orderId: id,
        movementType: eqMoveType,
        quantity: Number(eqQty),
        conditionOnReturn: eqMoveType === 'RETURN' ? eqCondition : null,
        personName: eqPerson || 'Production Crew',
        movementDate: todayIST(),
      });
      setEqModal(false);
      showToast(`Equipment ${eqMoveType} recorded`, 'success');
      load();
    } catch (err: any) {
      showToast(err.message || 'Equipment movement failed', 'error');
    }
  };

  const submitAssignKarigar = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/karigars/assignments', {
        orderId: id,
        karigarId: assignKarigarId,
        assignedDate: todayIST(),
        expectedCompletionDate: assignDueDate || data.order.due_date,
        workDescription: assignWorkDesc,
        paymentType: assignPayType,
        agreedRatePaise: rupeesInputToPaise(assignRateInr),
      });
      setAssignModal(false);
      setAssignWorkDesc('');
      showToast('Karigar assigned to order', 'success');
      load();
    } catch (err: any) {
      showToast(err.message || 'Assignment failed', 'error');
    }
  };

  const submitWorkTask = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/tasks', {
        orderId: id,
        karigarId: taskKarigarId || null,
        title: taskTitle,
        description: taskDesc || null,
        startDate: todayIST(),
        expectedCompletionDate: taskDue || data.order.due_date,
        status: 'IN_PROGRESS',
      });
      setTaskModal(false);
      setTaskTitle('');
      setTaskDesc('');
      showToast('Work task added', 'success');
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to add task', 'error');
    }
  };

  const updateTaskProgress = async (taskId: string, progressPercent: number) => {
    try {
      await api.put(`/api/tasks/${taskId}`, {
        progressPercent,
        status: progressPercent === 100 ? 'COMPLETED' : 'IN_PROGRESS',
      });
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to update task', 'error');
    }
  };

  const submitOrderExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/expenses', {
        title: expTitle,
        category: expCat,
        amountPaise: rupeesInputToPaise(expAmtInr),
        expenseDate: expDate,
        paymentMethod: expMethod,
        paidTo: expPaidTo,
        orderId: id,
      });
      setExpModal(false);
      setExpTitle('');
      setExpAmtInr('');
      setExpPaidTo('');
      showToast('Order expense recorded', 'success');
      load();
    } catch (err: any) {
      showToast(err.message || 'Expense failed', 'error');
    }
  };

  const submitSalaryPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/payments/karigar', {
        karigarId: salKarigarId,
        orderId: id,
        paymentKind: salKind,
        amountPaise: rupeesInputToPaise(salAmtInr),
        paymentDate: todayIST(),
        paymentMethod: salMethod,
        referenceNumber: salRef || null,
        idempotencyKey: `kpay-${id}-${Date.now()}`,
      });
      setSalaryModal(false);
      setSalAmtInr('');
      setSalRef('');
      showToast('Karigar salary payout recorded', 'success');
      load();
    } catch (err: any) {
      showToast(err.message || 'Payout failed', 'error');
    }
  };

  const submitOrderAttendance = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/attendance/bulk', {
        attendanceDate: attDate,
        allowUpdate: true,
        records: [{ karigarId: attKarigarId, status: attStatus, orderId: id }],
      });
      setAttModal(false);
      showToast('Attendance linked to order', 'success');
      load();
    } catch (err: any) {
      showToast(err.message || 'Attendance failed', 'error');
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !id) return;
    const fd = new FormData();
    fd.append('file', file);
    setUploadingFile(true);
    try {
      await api.post(`/api/orders/${id}/attachments`, fd);
      showToast('Attachment uploaded', 'success');
      load();
    } catch (err: any) {
      showToast(err.message || 'Upload failed', 'error');
    } finally {
      e.target.value = '';
      setUploadingFile(false);
    }
  };

  if (loading && !data) return <LoadingState />;
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return null;

  const { order, customer, items, statusHistory, materialMovements, equipmentMovements, assignments, tasks, attendance, expenses, karigarPayments, customerPayments, attachments, activityLogs, financials } = data;
  const paymentMethods: string[] = settings?.paymentMethods || ['Cash', 'UPI', 'Bank Transfer', 'Card'];
  const expCategories: string[] = settings?.expenseCategories || ['Material', 'Travel', 'Fuel', 'Food', 'Other'];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" size="sm" onClick={() => navigate('/orders')}>
          <ArrowLeft className="w-4 h-4" /> All Orders
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => navigate(`/orders/${id}/edit`)}>
            <Edit className="w-3.5 h-3.5" /> Edit
          </Button>
          <Button size="sm" variant="secondary" onClick={handleDuplicate}>
            <Copy className="w-3.5 h-3.5" /> Duplicate
          </Button>
          {order.status !== 'CANCELLED' && (
            <Button size="sm" variant="danger" onClick={() => setCancelModal(true)}>
              <Ban className="w-3.5 h-3.5" /> Cancel Order
            </Button>
          )}
        </div>
      </div>

      {/* Order Banner Header */}
      <Card className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-mono text-sm font-bold text-[#F4A261]">{order.order_code}</span>
            <OrderTypeBadge orderType={order.order_type} />
            <StatusBadge status={order.status} />
            <Badge tone={order.priority === 'URGENT' ? 'danger' : order.priority === 'HIGH' ? 'warning' : 'neutral'}>
              {order.priority}
            </Badge>
            <DemoBadge isDemo={order.is_demo} />
          </div>
          <h1 className="text-lg sm:text-xl font-semibold text-white">{order.title}</h1>
          <div className="text-xs text-[#A3A3A3] flex flex-wrap gap-x-4 gap-y-1">
            <span>Customer: <strong className="text-white">{customer?.full_name}</strong> ({customer?.primary_mobile})</span>
            <span>Source: {ORDER_SOURCE_LABELS[order.order_source] || order.order_source}</span>
            <span>Order Date: {formatDateShort(order.order_date)}</span>
            <span>Due: <strong className="text-white">{formatDateShort(order.due_date)}</strong></span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select value={statusTarget} onChange={e => handleStatusChange(e.target.value)} className="w-44">
            {ORDER_STATUS_FLOW.map(s => (
              <option key={s} value={s}>{ORDER_STATUS_LABELS[s]}</option>
            ))}
          </Select>
          <Button size="sm" onClick={() => { setPayKind('PARTIAL'); setPaymentModal(true); }}>
            <Wallet className="w-3.5 h-3.5" /> Record Payment
          </Button>
        </div>
      </Card>

      {/* 13-Tab Bar */}
      <div className="flex items-center gap-1 overflow-x-auto pb-1 border-b border-[#383838]">
        {TABS.map(t => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`px-3 py-2 text-xs font-medium rounded-t-lg whitespace-nowrap transition-colors cursor-pointer ${
              tab === t.id
                ? 'bg-[#242424] text-[#F4A261] border border-b-0 border-[#383838]'
                : 'text-[#A3A3A3] hover:text-white'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: OVERVIEW */}
      {tab === 'overview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatCard label="Revenue (Agreed)" value={formatINR(financials.revenuePaise)} icon={TrendingUp} />
            <StatCard label="Received" value={formatINR(financials.receivedPaise)} tone="success" icon={Wallet} />
            <StatCard
              label="Pending Customer"
              value={formatINR(financials.pendingCustomerPaise)}
              tone={financials.pendingCustomerPaise > 0 ? 'warning' : 'default'}
            />
            <StatCard
              label="Actual Net Profit"
              value={formatINR(financials.actualProfitPaise)}
              tone={financials.actualProfitPaise >= 0 ? 'accent' : 'danger'}
              subtext={`Margin: ${financials.profitMarginPercent}%`}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="p-4 space-y-3">
              <h3 className="text-sm font-semibold text-white">Order Details & Notes</h3>
              {order.description && <p className="text-xs text-[#A3A3A3] leading-relaxed">{order.description}</p>}
              {order.cancel_reason && (
                <div className="p-3 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/35 text-xs text-[#EF4444]">
                  <strong>Cancelled:</strong> {order.cancel_reason}
                </div>
              )}
              <div className="grid grid-cols-2 gap-2 text-xs pt-1">
                <div className="p-2.5 rounded-lg bg-[#171717]">
                  <div className="text-[#A3A3A3]">Special Instructions</div>
                  <div className="text-white mt-0.5">{order.special_instructions || 'None'}</div>
                </div>
                <div className="p-2.5 rounded-lg bg-[#171717]">
                  <div className="text-[#A3A3A3]">Internal Notes</div>
                  <div className="text-white mt-0.5">{order.internal_notes || 'None'}</div>
                </div>
              </div>

              {order.order_type === 'YOUTUBE_LIVE' && (
                <div className="p-3 rounded-lg bg-[#171717] border border-[#EF4444]/30 space-y-1.5 text-xs">
                  <div className="font-semibold text-[#F4A261]">YouTube Live Session Metadata</div>
                  <div>Session: <span className="text-white">{order.yt_live_session_name || '-'} ({order.yt_live_session_date || '-'})</span></div>
                  <div>Live Ref: <span className="text-white">{order.yt_live_order_ref || '-'}</span> · Variant: <span className="text-white">{order.yt_product_variant || '-'}</span></div>
                  <div>Confirmed: <span className="text-white">{order.yt_customer_confirmed ? 'Yes' : 'Pending'}</span> · Dispatch: <span className="text-white">{order.yt_dispatch_details || '-'}</span></div>
                </div>
              )}

              {order.order_type === 'EVENT_PRODUCTION' && (
                <div className="p-3 rounded-lg bg-[#171717] border border-[#F4A261]/30 space-y-1.5 text-xs">
                  <div className="font-semibold text-[#F4A261]">Event & Production Specifications</div>
                  <div>Event: <span className="text-white">{order.event_name || '-'} ({order.event_date || '-'})</span></div>
                  <div>Venue: <span className="text-white">{order.event_venue || '-'}</span> · Type: <span className="text-white">{order.event_type || '-'}</span></div>
                  <div>Sound: <span className="text-white">{order.sound_requirements || '-'}</span></div>
                  <div>Lighting: <span className="text-white">{order.lighting_requirements || '-'}</span></div>
                  <div>Stage/Decor: <span className="text-white">{order.stage_decor_requirements || '-'}</span></div>
                  <div>Crew/Gear: <span className="text-white">{order.crew_requirements || '-'} | {order.equipment_requirements || '-'}</span></div>
                </div>
              )}
            </Card>

            <Card className="p-4 space-y-3">
              <h3 className="text-sm font-semibold text-white">Status History</h3>
              <div className="space-y-2 max-h-72 overflow-y-auto">
                {statusHistory.map((h: any) => (
                  <div key={h.id} className="p-2.5 rounded-lg bg-[#171717] border border-[#383838] text-xs flex items-start justify-between gap-2">
                    <div>
                      <div className="font-medium text-white">
                        {h.from_status ? `${ORDER_STATUS_LABELS[h.from_status]} → ` : ''}{ORDER_STATUS_LABELS[h.to_status]}
                      </div>
                      {h.note && <div className="text-[#A3A3A3] mt-0.5">{h.note}</div>}
                    </div>
                    <span className="text-[11px] text-[#737373] shrink-0">{formatDateTimeIST(h.created_at)}</span>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        </div>
      )}

      {/* TAB 2: CUSTOMER */}
      {tab === 'customer' && (
        <Card className="p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-base font-semibold text-white">{customer?.full_name}</h3>
              <p className="text-xs text-[#A3A3A3]">{customer?.customer_code}</p>
            </div>
            <Button size="sm" variant="secondary" onClick={() => navigate(`/customers/${customer.id}`)}>
              Open Full Customer Profile <ExternalLink className="w-3.5 h-3.5" />
            </Button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-[#171717] border border-[#383838]">
              <div className="text-[#A3A3A3]">Primary Mobile</div>
              <div className="text-white font-medium mt-0.5">{customer?.primary_mobile}</div>
              {customer?.alternate_mobile && <div className="text-[#A3A3A3] mt-1">Alt: {customer.alternate_mobile}</div>}
            </div>
            <div className="p-3 rounded-lg bg-[#171717] border border-[#383838]">
              <div className="text-[#A3A3A3]">Location & Email</div>
              <div className="text-white mt-0.5">{customer?.address || '-'} {customer?.city ? `(${customer.city})` : ''}</div>
              <div className="text-[#A3A3A3] mt-0.5">{customer?.email || '-'}</div>
            </div>
            <div className="p-3 rounded-lg bg-[#171717] border border-[#383838]">
              <div className="text-[#A3A3A3]">Account Balance Across All Orders</div>
              <div className="text-white mt-0.5">Billed: {formatINR(customer?.totalBilledPaise)}</div>
              <div className="text-[#F59E0B] font-semibold">Outstanding: {formatINR(customer?.overallOutstandingPaise)}</div>
            </div>
          </div>
        </Card>
      )}

      {/* TAB 3: ITEMS / SERVICES */}
      {tab === 'items' && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Order Items & Services</h3>
            <Button size="sm" variant="secondary" onClick={() => navigate(`/orders/${id}/edit`)}>Edit Items</Button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#383838] text-[#A3A3A3]">
                  <th className="py-2">Item / Service</th>
                  <th className="py-2">Variant / Specs</th>
                  <th className="py-2 text-right">Qty</th>
                  <th className="py-2 text-right">Unit Price</th>
                  <th className="py-2 text-right">Line Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#383838]">
                {items.map((it: any) => (
                  <tr key={it.id}>
                    <td className="py-2.5 font-medium text-white">{it.item_name}</td>
                    <td className="py-2.5 text-[#A3A3A3]">{it.variant || it.description || '-'}</td>
                    <td className="py-2.5 text-right tabular-nums">{it.quantity} {it.unit}</td>
                    <td className="py-2.5 text-right tabular-nums">{formatINR(it.unit_price_paise)}</td>
                    <td className="py-2.5 text-right font-semibold tabular-nums text-[#F4A261]">{formatINR(it.line_total_paise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* TAB 4: MATERIALS (+ Equipment Quick Section) */}
      {tab === 'materials' && (
        <div className="space-y-4">
          <Card className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-white">Order Material Movements</h3>
                <p className="text-xs text-[#A3A3A3]">
                  Consumed/Lost Cost: <strong className="text-[#F4A261]">{formatINR(financials.materialConsumedCostPaise)}</strong> · Currently Issued Out Value: {formatINR(financials.materialIssuedValuePaise)}
                </p>
              </div>
              <Button size="sm" onClick={() => { setMatId(allMaterials[0]?.id || ''); setMatModal(true); }}>
                <Package className="w-3.5 h-3.5" /> Record Material Movement
              </Button>
            </div>
            {materialMovements.length === 0 ? (
              <p className="text-xs text-[#A3A3A3] py-4 text-center">No materials issued or consumed for this order yet.</p>
            ) : (
              <div className="space-y-2">
                {materialMovements.map((m: any) => (
                  <div key={m.id} className="p-2.5 rounded-lg bg-[#171717] border border-[#383838] flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="font-semibold text-white">{m.material_name}</span>
                      <span className="text-[#A3A3A3] ml-2">({m.movement_type}) · {m.quantity} {m.unit}</span>
                      <div className="text-[#A3A3A3]">By: {m.person_name} · {formatDateShort(m.movement_date)} {m.notes ? `· ${m.notes}` : ''}</div>
                    </div>
                    <span className="font-semibold tabular-nums text-[#F4A261]">{formatINR(m.total_cost_paise)}</span>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white">Equipment Issued / Returned for Order</h3>
              <Button size="sm" variant="secondary" onClick={() => { setEqId(allEquipment[0]?.id || ''); setEqModal(true); }}>
                <MonitorSpeaker className="w-3.5 h-3.5" /> Issue / Return Equipment
              </Button>
            </div>
            {equipmentMovements.length === 0 ? (
              <p className="text-xs text-[#A3A3A3] py-3 text-center">No equipment assigned to this order.</p>
            ) : (
              <div className="space-y-2">
                {equipmentMovements.map((em: any) => (
                  <div key={em.id} className="p-2.5 rounded-lg bg-[#171717] border border-[#383838] flex items-center justify-between text-xs">
                    <div>
                      <span className="font-semibold text-white">{em.equipment_name}</span>
                      <span className="text-[#A3A3A3] ml-2">{em.movement_type} × {em.quantity}</span>
                      {em.condition_on_return && <span className="ml-2 text-[#F59E0B]">Condition: {em.condition_on_return}</span>}
                    </div>
                    <span className="text-[#A3A3A3]">{em.person_name} · {formatDateShort(em.movement_date)}</span>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 5: KARIGARS / CREW */}
      {tab === 'karigars' && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Assigned Karigars & Crew</h3>
            <Button
              size="sm"
              onClick={() => {
                const first = allKarigars[0];
                if (first) {
                  setAssignKarigarId(first.id);
                  setAssignPayType(first.payment_type);
                  setAssignRateInr(String(Number(first.default_rate_paise || 0) / 100));
                }
                setAssignDueDate(order.due_date);
                setAssignModal(true);
              }}
            >
              <Hammer className="w-3.5 h-3.5" /> Assign Karigar
            </Button>
          </div>
          {assignments.length === 0 ? (
            <p className="text-xs text-[#A3A3A3] py-6 text-center">No karigars assigned to this order yet.</p>
          ) : (
            <div className="space-y-2">
              {assignments.map((a: any) => (
                <div key={a.id} className="p-3 rounded-lg bg-[#171717] border border-[#383838] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-white cursor-pointer hover:text-[#F4A261]" onClick={() => navigate(`/karigars/${a.karigar_id}`)}>
                        {a.karigar_name}
                      </span>
                      <Badge>{PAYMENT_TYPE_LABELS[a.payment_type]}</Badge>
                      <StatusBadge status={a.work_status} />
                    </div>
                    <div className="text-[#A3A3A3] mt-1">{a.work_description}</div>
                    <div className="text-[11px] text-[#737373] mt-0.5">
                      Assigned: {formatDateShort(a.assigned_date)} · Agreed Rate: {formatINR(a.agreed_rate_paise)}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {a.work_status !== 'COMPLETED' && (
                      <Button
                        size="sm"
                        variant="success"
                        onClick={async () => {
                          await api.put(`/api/karigars/assignments/${a.id}`, { workStatus: 'COMPLETED' });
                          load();
                        }}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" /> Mark Done
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* TAB 6: WORK PROGRESS */}
      {tab === 'progress' && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Work Progress & Tasks</h3>
            <Button size="sm" onClick={() => { setTaskDue(order.due_date); setTaskModal(true); }}>
              <Plus className="w-3.5 h-3.5" /> Add Task
            </Button>
          </div>
          {tasks.length === 0 ? (
            <p className="text-xs text-[#A3A3A3] py-6 text-center">No work tasks tracked for this order yet.</p>
          ) : (
            <div className="space-y-2.5">
              {tasks.map((t: any) => (
                <div key={t.id} className="p-3 rounded-lg bg-[#171717] border border-[#383838] space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="text-sm font-semibold text-white">{t.title}</span>
                      {t.karigar_name && <span className="text-[#A3A3A3] ml-2">· {t.karigar_name}</span>}
                    </div>
                    <StatusBadge status={t.status} />
                  </div>
                  {t.description && <p className="text-[#A3A3A3]">{t.description}</p>}
                  <div className="flex items-center gap-3">
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="10"
                      value={t.progress_percent}
                      onChange={e => updateTaskProgress(t.id, Number(e.target.value))}
                      className="flex-1 accent-[#F4A261]"
                    />
                    <span className="font-mono font-semibold text-[#F4A261] w-10 text-right">{t.progress_percent}%</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* TAB 7: ATTENDANCE */}
      {tab === 'attendance' && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Order-Linked Karigar Attendance</h3>
            <Button size="sm" onClick={() => { setAttKarigarId(allKarigars[0]?.id || ''); setAttModal(true); }}>
              <Plus className="w-3.5 h-3.5" /> Mark Order Attendance
            </Button>
          </div>
          {attendance.length === 0 ? (
            <p className="text-xs text-[#A3A3A3] py-6 text-center">No attendance days specifically linked to this order.</p>
          ) : (
            <div className="space-y-2">
              {attendance.map((a: any) => (
                <div key={a.id} className="p-2.5 rounded-lg bg-[#171717] border border-[#383838] flex items-center justify-between text-xs">
                  <div>
                    <span className="font-semibold text-white">{a.karigar_name}</span>
                    <span className="text-[#A3A3A3] ml-2">{formatDateShort(a.attendance_date)}</span>
                    <span className="ml-2"><StatusBadge status={a.status} /></span>
                  </div>
                  <span className="font-semibold tabular-nums text-[#22C55E]">{formatINR(a.earned_paise)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* TAB 8: EXPENSES */}
      {tab === 'expenses' && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-white">Order-Specific Expenses</h3>
              <p className="text-xs text-[#A3A3A3]">Total Order Expenses: <strong className="text-[#F4A261]">{formatINR(financials.orderExpensesPaise)}</strong></p>
            </div>
            <Button size="sm" onClick={() => setExpModal(true)}>
              <ReceiptIndianRupee className="w-3.5 h-3.5" /> Add Order Expense
            </Button>
          </div>
          {expenses.length === 0 ? (
            <p className="text-xs text-[#A3A3A3] py-6 text-center">No expenses linked to this order.</p>
          ) : (
            <div className="space-y-2">
              {expenses.map((ex: any) => (
                <div key={ex.id} className="p-2.5 rounded-lg bg-[#171717] border border-[#383838] flex items-center justify-between text-xs">
                  <div>
                    <div className="font-semibold text-white">{ex.title} <Badge className="ml-1">{ex.category}</Badge></div>
                    <div className="text-[#A3A3A3] mt-0.5">{formatDateShort(ex.expense_date)} · Paid to {ex.paid_to} ({ex.payment_method})</div>
                  </div>
                  <span className="font-semibold tabular-nums text-white">{formatINR(ex.amount_paise)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* TAB 9: SALARY */}
      {tab === 'salary' && (
        <Card className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-white">Karigar Labour & Salary Payouts (This Order)</h3>
              <p className="text-xs text-[#A3A3A3]">
                Accrued Labour: <strong className="text-white">{formatINR(financials.accruedKarigarLabourPaise)}</strong> · Paid: <strong className="text-[#22C55E]">{formatINR(financials.karigarPaidForOrderPaise)}</strong> · Pending: <strong className="text-[#F59E0B]">{formatINR(financials.karigarPendingForOrderPaise)}</strong>
              </p>
            </div>
            <Button size="sm" onClick={() => { setSalKarigarId(assignments[0]?.karigar_id || allKarigars[0]?.id || ''); setSalaryModal(true); }}>
              <Plus className="w-3.5 h-3.5" /> Record Payout
            </Button>
          </div>
          {karigarPayments.length === 0 ? (
            <p className="text-xs text-[#A3A3A3] py-6 text-center">No salary payouts linked specifically to this order yet.</p>
          ) : (
            <div className="space-y-2">
              {karigarPayments.map((kp: any) => (
                <div key={kp.id} className="p-2.5 rounded-lg bg-[#171717] border border-[#383838] flex items-center justify-between text-xs">
                  <div>
                    <span className="font-mono text-[#F4A261] mr-2">{kp.payout_code}</span>
                    <span className="font-semibold text-white">{kp.karigar_name}</span>
                    <span className="text-[#A3A3A3] ml-2">({kp.payment_kind}) · {kp.payment_method} · {formatDateShort(kp.payment_date)}</span>
                  </div>
                  <span className={`font-semibold tabular-nums ${kp.is_reversed ? 'line-through text-[#EF4444]' : 'text-[#22C55E]'}`}>
                    {formatINR(kp.amount_paise)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* TAB 10: CUSTOMER PAYMENTS */}
      {tab === 'payments' && (
        <Card className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-white">Customer Payment Ledger</h3>
              <p className="text-xs text-[#A3A3A3]">
                Agreed: <strong className="text-white">{formatINR(financials.revenuePaise)}</strong> · Received: <strong className="text-[#22C55E]">{formatINR(financials.receivedPaise)}</strong> · Remaining: <strong className="text-[#F59E0B]">{formatINR(financials.pendingCustomerPaise)}</strong>
              </p>
            </div>
            <Button size="sm" onClick={() => { setPayKind('PARTIAL'); setPaymentModal(true); }}>
              <Plus className="w-3.5 h-3.5" /> Record Payment
            </Button>
          </div>
          {customerPayments.length === 0 ? (
            <p className="text-xs text-[#A3A3A3] py-6 text-center">No customer payments recorded yet (payments remain optional until collected).</p>
          ) : (
            <div className="space-y-2">
              {customerPayments.map((cp: any) => (
                <div key={cp.id} className="p-3 rounded-lg bg-[#171717] border border-[#383838] flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-semibold text-[#F4A261]">{cp.payment_code}</span>
                      <Badge tone={cp.is_reversed ? 'danger' : 'success'}>{cp.is_reversed ? 'REVERSED' : cp.payment_kind}</Badge>
                      <span className="text-[#A3A3A3]">{formatDateShort(cp.payment_date)} · {cp.payment_method}</span>
                    </div>
                    {cp.transaction_ref && <div className="text-[#A3A3A3] mt-0.5">Ref: {cp.transaction_ref}</div>}
                    {cp.reversed_reason && <div className="text-[#EF4444] mt-0.5">Reversal Reason: {cp.reversed_reason}</div>}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`text-sm font-semibold tabular-nums ${cp.is_reversed ? 'line-through text-[#737373]' : 'text-[#22C55E]'}`}>
                      {formatINR(cp.amount_paise)}
                    </span>
                    {!cp.is_reversed && (
                      <Button size="sm" variant="ghost" onClick={() => reverseCustomerPayment(cp.id)}>
                        Reverse
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* TAB 11: PROFIT & LOSS */}
      {tab === 'pnl' && (
        <Card className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-base font-semibold text-white">Reconciled Order Profit & Loss Statement</h3>
              <p className="text-xs text-[#A3A3A3]">Accrued karigar labour is included once; salary payouts do not double-count.</p>
            </div>
            <Badge tone={financials.actualProfitPaise >= 0 ? 'success' : 'danger'}>
              Margin: {financials.profitMarginPercent}%
            </Badge>
          </div>

          <div className="divide-y divide-[#383838] text-sm">
            <div className="py-2.5 flex justify-between">
              <span className="text-white font-medium">Agreed Order Revenue</span>
              <span className="font-semibold tabular-nums text-white">{formatINR(financials.revenuePaise)}</span>
            </div>
            <div className="py-2.5 flex justify-between text-xs text-[#A3A3A3]">
              <span>Cash Received from Customer ({formatINR(financials.pendingCustomerPaise)} pending)</span>
              <span className="tabular-nums text-[#22C55E]">{formatINR(financials.receivedPaise)}</span>
            </div>
            <div className="py-2.5 flex justify-between text-[#A3A3A3]">
              <span>Less: Consumed / Damaged / Lost Materials</span>
              <span className="tabular-nums text-white">− {formatINR(financials.materialConsumedCostPaise)}</span>
            </div>
            <div className="py-2.5 flex justify-between text-[#A3A3A3]">
              <span>Less: Order Expenses (Travel, Food, Freight, etc.)</span>
              <span className="tabular-nums text-white">− {formatINR(financials.orderExpensesPaise)}</span>
            </div>
            <div className="py-2.5 flex justify-between text-[#A3A3A3]">
              <span>Less: Accrued Karigar Labour Cost</span>
              <span className="tabular-nums text-white">− {formatINR(financials.accruedKarigarLabourPaise)}</span>
            </div>
            <div className="py-2.5 flex justify-between font-medium">
              <span className="text-white">Total Order Cost</span>
              <span className="tabular-nums text-[#F59E0B]">{formatINR(financials.totalOrderCostPaise)}</span>
            </div>
            <div className="py-3 flex justify-between text-base font-bold">
              <span className="text-white">Actual Recorded Order Profit</span>
              <span className={`tabular-nums ${financials.actualProfitPaise >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                {formatINR(financials.actualProfitPaise)}
              </span>
            </div>
            {financials.estimatedCostPaise > 0 && (
              <div className="py-2.5 flex justify-between text-xs text-[#A3A3A3]">
                <span>Estimated Profit (vs initial cost budget {formatINR(financials.estimatedCostPaise)})</span>
                <span className="tabular-nums">{formatINR(financials.estimatedProfitPaise)}</span>
              </div>
            )}
          </div>
        </Card>
      )}

      {/* TAB 12: ATTACHMENTS */}
      {tab === 'attachments' && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Reference Files & Attachments</h3>
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F4A261] text-[#111111] text-xs font-semibold cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              {uploadingFile ? 'Uploading...' : 'Upload Image / PDF'}
              <input type="file" accept="image/*,.pdf,.csv,.xls,.xlsx" className="hidden" onChange={handleFileUpload} disabled={uploadingFile} />
            </label>
          </div>
          {attachments.length === 0 ? (
            <p className="text-xs text-[#A3A3A3] py-6 text-center">No attachments uploaded yet.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {attachments.map((att: any) => (
                <div key={att.id} className="p-3 rounded-lg bg-[#171717] border border-[#383838] flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-white truncate">{att.file_name}</div>
                    <div className="text-[#A3A3A3]">{Math.round(att.size_bytes / 1024)} KB</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await downloadFile(`/api/system/files/${encodeURIComponent(att.storage_path)}?download=1`, att.file_name || att.storage_path);
                        } catch (err: any) {
                          showToast(err.message || 'Failed to download attachment', 'error');
                        }
                      }}
                      className="p-1.5 rounded hover:bg-[#2D2D2D] text-[#F4A261] cursor-pointer"
                      title="Open / Download"
                    >
                      <Download className="w-4 h-4" />
                    </button>
                    <button
                      onClick={async () => {
                        try {
                          await api.delete(`/api/orders/${id}/attachments/${att.id}`);
                          showToast('Attachment removed', 'info');
                          load();
                        } catch (err: any) {
                          showToast(err.message || 'Failed to delete attachment', 'error');
                        }
                      }}
                      className="p-1.5 rounded hover:bg-[#2D2D2D] text-[#EF4444]"
                      title="Delete attachment"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* TAB 13: ACTIVITY HISTORY */}
      {tab === 'activity' && (
        <Card className="p-4 space-y-2.5">
          <h3 className="text-sm font-semibold text-white">Order Audit & Activity Timeline</h3>
          {activityLogs.length === 0 ? (
            <p className="text-xs text-[#A3A3A3] py-4 text-center">No activity logs recorded.</p>
          ) : (
            <div className="space-y-2">
              {activityLogs.map((a: any) => (
                <div key={a.id} className="p-2.5 rounded-lg bg-[#171717] border border-[#383838] flex items-center justify-between gap-2 text-xs">
                  <div>
                    <Badge className="mr-2">{a.action}</Badge>
                    <span className="text-white">{a.summary}</span>
                  </div>
                  <span className="text-[11px] text-[#737373] shrink-0">{formatDateTimeIST(a.created_at)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* MODALS */}
      <Modal open={cancelModal} onClose={() => setCancelModal(false)} title="Cancel Order">
        <form onSubmit={handleConfirmCancel} className="space-y-3">
          <p className="text-xs text-[#A3A3A3]">
            Cancelling preserves all payment and inventory history for auditing. Please enter the cancellation reason:
          </p>
          <Textarea label="Cancellation Reason *" value={cancelReason} onChange={e => setCancelReason(e.target.value)} required />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCancelModal(false)}>Keep Order</Button>
            <Button type="submit" variant="danger">Confirm Cancellation</Button>
          </div>
        </form>
      </Modal>

      <Modal open={paymentModal} onClose={() => setPaymentModal(false)} title="Record Customer Payment">
        <form onSubmit={submitCustomerPayment} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Select label="Payment Type" value={payKind} onChange={e => setPayKind(e.target.value as any)}>
              <option value="ADVANCE">Advance</option>
              <option value="PARTIAL">Additional / Partial</option>
              <option value="FINAL">Final Settlement</option>
              <option value="REFUND">Refund</option>
            </Select>
            <Input label="Amount (₹) *" type="number" step="any" min="1" value={payAmountInr} onChange={e => setPayAmountInr(e.target.value)} required />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Input label="Payment Date *" type="date" value={payDate} onChange={e => setPayDate(e.target.value)} required />
            <Select label="Method" value={payMethod} onChange={e => setPayMethod(e.target.value)}>
              {paymentMethods.map(m => <option key={m} value={m}>{m}</option>)}
            </Select>
          </div>
          <Input label="Transaction Reference" value={payRef} onChange={e => setPayRef(e.target.value)} />
          <Input label="Notes" value={payNotes} onChange={e => setPayNotes(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setPaymentModal(false)}>Cancel</Button>
            <Button type="submit">Save Payment</Button>
          </div>
        </form>
      </Modal>

      <Modal open={matModal} onClose={() => setMatModal(false)} title="Order Material Movement">
        <form onSubmit={submitMaterialMovement} className="space-y-3">
          <Select label="Material *" value={matId} onChange={e => setMatId(e.target.value)} required>
            {allMaterials.map(m => (
              <option key={m.id} value={m.id}>{m.name} (Avail: {m.available_qty} {m.unit}, Issued: {m.issued_qty})</option>
            ))}
          </Select>
          <div className="grid grid-cols-2 gap-3">
            <Select label="Movement Type" value={matType} onChange={e => setMatType(e.target.value as any)}>
              <option value="ISSUED">Issue to Order</option>
              <option value="CONSUMED">Mark Consumed</option>
              <option value="RETURNED_UNUSED">Return Unused to Store</option>
              <option value="DAMAGED">Damaged</option>
              <option value="LOST">Lost</option>
            </Select>
            <Input label="Quantity *" type="number" step="any" min="0.01" value={matQty} onChange={e => setMatQty(e.target.value)} required />
          </div>
          <Input label="Person Receiving / Returning *" value={matPerson} onChange={e => setMatPerson(e.target.value)} required />
          <Input label="Notes" value={matNotes} onChange={e => setMatNotes(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setMatModal(false)}>Cancel</Button>
            <Button type="submit">Record Movement</Button>
          </div>
        </form>
      </Modal>

      <Modal open={eqModal} onClose={() => setEqModal(false)} title="Equipment Movement">
        <form onSubmit={submitEquipmentMovement} className="space-y-3">
          <Select label="Equipment *" value={eqId} onChange={e => setEqId(e.target.value)} required>
            {allEquipment.map(eq => (
              <option key={eq.id} value={eq.id}>{eq.name} (Avail: {eq.available_qty}, Issued: {eq.issued_qty})</option>
            ))}
          </Select>
          <div className="grid grid-cols-2 gap-3">
            <Select label="Action" value={eqMoveType} onChange={e => setEqMoveType(e.target.value as any)}>
              <option value="ISSUE">Issue Equipment</option>
              <option value="RETURN">Return Equipment</option>
            </Select>
            <Input label="Quantity *" type="number" min="1" value={eqQty} onChange={e => setEqQty(e.target.value)} required />
          </div>
          {eqMoveType === 'RETURN' && (
            <Select label="Condition on Return" value={eqCondition} onChange={e => setEqCondition(e.target.value as any)}>
              <option value="GOOD">Good</option>
              <option value="MINOR_WEAR">Minor Wear</option>
              <option value="DAMAGED">Damaged</option>
              <option value="LOST">Lost</option>
            </Select>
          )}
          <Input label="Crew Member *" value={eqPerson} onChange={e => setEqPerson(e.target.value)} required />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setEqModal(false)}>Cancel</Button>
            <Button type="submit">Confirm</Button>
          </div>
        </form>
      </Modal>

      <Modal open={assignModal} onClose={() => setAssignModal(false)} title="Assign Karigar to Order">
        <form onSubmit={submitAssignKarigar} className="space-y-3">
          <Select
            label="Karigar *"
            value={assignKarigarId}
            onChange={e => {
              const k = allKarigars.find(x => x.id === e.target.value);
              setAssignKarigarId(e.target.value);
              if (k) {
                setAssignPayType(k.payment_type);
                setAssignRateInr(String(Number(k.default_rate_paise || 0) / 100));
              }
            }}
            required
          >
            {allKarigars.map(k => (
              <option key={k.id} value={k.id}>{k.full_name} ({k.karigar_code})</option>
            ))}
          </Select>
          <Input label="Work Description *" value={assignWorkDesc} onChange={e => setAssignWorkDesc(e.target.value)} required />
          <div className="grid grid-cols-2 gap-3">
            <Select label="Payment Type" value={assignPayType} onChange={e => setAssignPayType(e.target.value as any)}>
              <option value="DAILY_WAGE">Daily Wage</option>
              <option value="FIXED_PER_ORDER">Fixed Per Order</option>
              <option value="CUSTOM">Custom Payment</option>
            </Select>
            <Input label="Agreed Rate (₹) *" type="number" step="any" min="0" value={assignRateInr} onChange={e => setAssignRateInr(e.target.value)} required />
          </div>
          <Input label="Expected Completion Date" type="date" value={assignDueDate} onChange={e => setAssignDueDate(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAssignModal(false)}>Cancel</Button>
            <Button type="submit">Assign Worker</Button>
          </div>
        </form>
      </Modal>

      <Modal open={taskModal} onClose={() => setTaskModal(false)} title="Add Work Task">
        <form onSubmit={submitWorkTask} className="space-y-3">
          <Input label="Task Title *" value={taskTitle} onChange={e => setTaskTitle(e.target.value)} required />
          <Select label="Assigned Karigar" value={taskKarigarId} onChange={e => setTaskKarigarId(e.target.value)}>
            <option value="">Unassigned</option>
            {allKarigars.map(k => <option key={k.id} value={k.id}>{k.full_name}</option>)}
          </Select>
          <Input label="Target Completion Date *" type="date" value={taskDue} onChange={e => setTaskDue(e.target.value)} required />
          <Textarea label="Description" rows={2} value={taskDesc} onChange={e => setTaskDesc(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setTaskModal(false)}>Cancel</Button>
            <Button type="submit">Add Task</Button>
          </div>
        </form>
      </Modal>

      <Modal open={expModal} onClose={() => setExpModal(false)} title="Add Order Expense">
        <form onSubmit={submitOrderExpense} className="space-y-3">
          <Input label="Expense Title *" value={expTitle} onChange={e => setExpTitle(e.target.value)} required />
          <div className="grid grid-cols-2 gap-3">
            <Select label="Category" value={expCat} onChange={e => setExpCat(e.target.value)}>
              {expCategories.map(c => <option key={c} value={c}>{c}</option>)}
            </Select>
            <Input label="Amount (₹) *" type="number" step="any" min="1" value={expAmtInr} onChange={e => setExpAmtInr(e.target.value)} required />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Input label="Date *" type="date" value={expDate} onChange={e => setExpDate(e.target.value)} required />
            <Select label="Method" value={expMethod} onChange={e => setExpMethod(e.target.value)}>
              {paymentMethods.map(m => <option key={m} value={m}>{m}</option>)}
            </Select>
          </div>
          <Input label="Paid To *" value={expPaidTo} onChange={e => setExpPaidTo(e.target.value)} required />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setExpModal(false)}>Cancel</Button>
            <Button type="submit">Save Expense</Button>
          </div>
        </form>
      </Modal>

      <Modal open={salaryModal} onClose={() => setSalaryModal(false)} title="Record Order Karigar Payout">
        <form onSubmit={submitSalaryPayout} className="space-y-3">
          <Select label="Karigar *" value={salKarigarId} onChange={e => setSalKarigarId(e.target.value)} required>
            {allKarigars.map(k => <option key={k.id} value={k.id}>{k.full_name} ({k.karigar_code})</option>)}
          </Select>
          <div className="grid grid-cols-2 gap-3">
            <Select label="Payout Type" value={salKind} onChange={e => setSalKind(e.target.value as any)}>
              <option value="ADVANCE">Advance</option>
              <option value="PARTIAL">Partial</option>
              <option value="FULL">Full Settlement</option>
            </Select>
            <Input label="Amount (₹) *" type="number" step="any" min="1" value={salAmtInr} onChange={e => setSalAmtInr(e.target.value)} required />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Select label="Method" value={salMethod} onChange={e => setSalMethod(e.target.value)}>
              {paymentMethods.map(m => <option key={m} value={m}>{m}</option>)}
            </Select>
            <Input label="Reference No." value={salRef} onChange={e => setSalRef(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setSalaryModal(false)}>Cancel</Button>
            <Button type="submit">Record Payout</Button>
          </div>
        </form>
      </Modal>

      <Modal open={attModal} onClose={() => setAttModal(false)} title="Mark Attendance for This Order">
        <form onSubmit={submitOrderAttendance} className="space-y-3">
          <Select label="Karigar *" value={attKarigarId} onChange={e => setAttKarigarId(e.target.value)} required>
            {allKarigars.map(k => <option key={k.id} value={k.id}>{k.full_name}</option>)}
          </Select>
          <div className="grid grid-cols-2 gap-3">
            <Input label="Date *" type="date" value={attDate} onChange={e => setAttDate(e.target.value)} required />
            <Select label="Status" value={attStatus} onChange={e => setAttStatus(e.target.value as any)}>
              <option value="PRESENT">Present (Full Day)</option>
              <option value="HALF_DAY">Half Day</option>
              <option value="ABSENT">Absent</option>
              <option value="LEAVE">Leave</option>
            </Select>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAttModal(false)}>Cancel</Button>
            <Button type="submit">Save Attendance</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
