import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Calendar as CalIcon, ChevronLeft, ChevronRight, Plus, AlertTriangle, Edit2, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { formatDate, todayIST } from '../lib/format';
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
  StatusBadge,
  Textarea,
} from '../components/ui/Primitives';

const EVENT_COLORS: Record<string, string> = {
  ORDER_DUE: 'bg-[#F4A261]/20 text-[#F4A261] border-[#F4A261]/40',
  EVENT_DATE: 'bg-purple-500/20 text-purple-300 border-purple-500/40',
  SCHEDULE: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
  TASK_DEADLINE: 'bg-[#22C55E]/20 text-[#22C55E] border-[#22C55E]/40',
  KARIGAR_ASSIGNMENT: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
};

export function CalendarPage() {
  const { showToast } = useToast();
  const [view, setView] = useState<'monthly' | 'weekly' | 'daily' | 'agenda'>('monthly');
  const [cursorDate, setCursorDate] = useState(() => todayIST());
  const [orderTypeFilter, setOrderTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [events, setEvents] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [karigars, setKarigars] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({
    title: '',
    eventType: 'CUSTOM_SCHEDULE',
    orderId: '',
    karigarId: '',
    startDate: todayIST(),
    startTime: '09:00',
    endDate: todayIST(),
    endTime: '18:00',
    location: '',
    notes: '',
    allowConflict: false,
  });
  const [conflictMsg, setConflictMsg] = useState('');
  const [conflictDetails, setConflictDetails] = useState<Array<{ source: string; detail: string }>>([]);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<any>(null);
  const [deleting, setDeleting] = useState(false);

  const { rangeFrom, rangeTo, monthGrid } = useMemo(() => {
    const [y, m, d] = cursorDate.split('-').map(Number);
    const base = new Date(Date.UTC(y, m - 1, d));

    if (view === 'monthly') {
      const firstOfMonth = new Date(Date.UTC(y, m - 1, 1));
      const startDay = firstOfMonth.getUTCDay();
      const startGrid = new Date(firstOfMonth);
      startGrid.setUTCDate(startGrid.getUTCDate() - startDay);

      const days: string[] = [];
      for (let i = 0; i < 42; i++) {
        const dt = new Date(startGrid);
        dt.setUTCDate(dt.getUTCDate() + i);
        days.push(dt.toISOString().slice(0, 10));
      }
      return { rangeFrom: days[0], rangeTo: days[41], monthGrid: days };
    }

    if (view === 'weekly') {
      const dayOfWeek = base.getUTCDay();
      const start = new Date(base);
      start.setUTCDate(start.getUTCDate() - dayOfWeek);
      const days: string[] = [];
      for (let i = 0; i < 7; i++) {
        const dt = new Date(start);
        dt.setUTCDate(dt.getUTCDate() + i);
        days.push(dt.toISOString().slice(0, 10));
      }
      return { rangeFrom: days[0], rangeTo: days[6], monthGrid: days };
    }

    if (view === 'daily') {
      return { rangeFrom: cursorDate, rangeTo: cursorDate, monthGrid: [cursorDate] };
    }

    const end = new Date(base);
    end.setUTCDate(end.getUTCDate() + 45);
    return { rangeFrom: cursorDate, rangeTo: end.toISOString().slice(0, 10), monthGrid: [] };
  }, [cursorDate, view]);

  const loadData = async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ start: rangeFrom, end: rangeTo });
      if (orderTypeFilter) q.set('orderType', orderTypeFilter);
      if (statusFilter) q.set('status', statusFilter);
      const [calRes, ordRes, karRes] = await Promise.all([
        api.get(`/api/calendar?${q}`),
        api.get('/api/orders?limit=100'),
        api.get('/api/karigars?status=active'),
      ]);
      setEvents(calRes.events || []);
      setOrders(ordRes.orders || []);
      setKarigars(karRes.karigars || []);
    } catch (err: any) {
      showToast(err.message || 'Failed to load calendar', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [rangeFrom, rangeTo, orderTypeFilter, statusFilter]);

  const shiftCursor = (delta: number) => {
    const [y, m, d] = cursorDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (view === 'monthly') dt.setUTCMonth(dt.getUTCMonth() + delta);
    else if (view === 'weekly') dt.setUTCDate(dt.getUTCDate() + delta * 7);
    else dt.setUTCDate(dt.getUTCDate() + delta);
    setCursorDate(dt.toISOString().slice(0, 10));
  };

  const openNew = (dateStr?: string) => {
    setEditingId(null);
    setConflictMsg('');
    setConflictDetails([]);
    setForm({
      title: '',
      eventType: 'CUSTOM_SCHEDULE',
      orderId: '',
      karigarId: '',
      startDate: dateStr || todayIST(),
      startTime: '09:00',
      endDate: dateStr || todayIST(),
      endTime: '18:00',
      location: '',
      notes: '',
      allowConflict: false,
    });
    setModalOpen(true);
  };

  const openEdit = (ev: any) => {
    const raw = ev.meta?.rawEvent;
    const startDt = raw?.start_datetime || ev.startDatetime || `${ev.date}T09:00`;
    const endDt = raw?.end_datetime || ev.endDatetime || `${ev.date}T18:00`;
    setEditingId(ev.id);
    setConflictMsg('');
    setConflictDetails([]);
    setForm({
      title: raw?.title || ev.title || '',
      eventType: raw?.event_type || ev.meta?.eventType || ev.status || 'CUSTOM_SCHEDULE',
      orderId: raw?.order_id || ev.orderId || '',
      karigarId: raw?.karigar_id || ev.karigarId || '',
      startDate: startDt.slice(0, 10),
      startTime: startDt.length >= 16 ? startDt.slice(11, 16) : '09:00',
      endDate: endDt.slice(0, 10),
      endTime: endDt.length >= 16 ? endDt.slice(11, 16) : '18:00',
      location: raw?.location || ev.location || '',
      notes: raw?.notes || ev.meta?.notes || '',
      allowConflict: false,
    });
    setModalOpen(true);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(`/api/calendar/events/${deleteTarget.id}`);
      showToast('Schedule deleted', 'info');
      setDeleteTarget(null);
      setModalOpen(false);
      setEditingId(null);
      loadData();
    } catch (err: any) {
      showToast(err.message || 'Failed to delete schedule', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setConflictMsg('');
    setConflictDetails([]);
    try {
      const payload = {
        title: form.title,
        eventType: form.eventType,
        startDatetime: `${form.startDate}T${form.startTime || '00:00'}`,
        endDatetime: `${form.endDate || form.startDate}T${form.endTime || '23:59'}`,
        orderId: form.orderId || null,
        karigarId: form.karigarId || null,
        location: form.location || null,
        notes: form.notes || null,
        allowConflict: form.allowConflict,
      };
      if (editingId) {
        const res = await api.put(`/api/calendar/events/${editingId}`, payload);
        showToast(res.conflictWarning ? `Schedule updated (${res.conflictWarning})` : 'Schedule updated', 'success');
      } else {
        const res = await api.post('/api/calendar/events', payload);
        showToast(res.conflictWarning ? `Schedule created (${res.conflictWarning})` : 'Schedule created', 'success');
      }
      setModalOpen(false);
      loadData();
    } catch (err: any) {
      if (err.status === 409) {
        setConflictMsg(err.message);
        setConflictDetails(Array.isArray(err.data?.conflicts) ? err.data.conflicts : []);
      } else {
        showToast(err.message || 'Failed to save schedule', 'error');
      }
    } finally {
      setSaving(false);
    }
  };

  const currentMonth = cursorDate.slice(0, 7);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Calendar & Scheduling"
        subtitle="Order deliveries, live production bookings, crew schedules & task deadlines"
        actions={
          <Button size="sm" onClick={() => openNew()}>
            <Plus className="w-4 h-4" /> Add Schedule
          </Button>
        }
      />

      <Card className="p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="secondary" onClick={() => shiftCursor(-1)}>
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setCursorDate(todayIST())}>
            Today
          </Button>
          <Button size="sm" variant="secondary" onClick={() => shiftCursor(1)}>
            <ChevronRight className="w-4 h-4" />
          </Button>
          <span className="ml-2 text-sm font-semibold text-white">
            {view === 'monthly'
              ? new Date(cursorDate + 'T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
              : `${formatDate(rangeFrom)} – ${formatDate(rangeTo)}`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select value={orderTypeFilter} onChange={e => setOrderTypeFilter(e.target.value)} className="w-40 py-1 text-xs">
            <option value="">All Order Types</option>
            <option value="YOUTUBE_LIVE">YouTube Live</option>
            <option value="PRODUCT">Product Order</option>
            <option value="SERVICE">Service / Work</option>
            <option value="EVENT_PRODUCTION">Event Production</option>
            <option value="CUSTOM">Custom Order</option>
          </Select>

          <Select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className="w-36 py-1 text-xs">
            <option value="">All Statuses</option>
            <option value="NEW">New</option>
            <option value="CONFIRMED">Confirmed</option>
            <option value="IN_PROGRESS">In Progress</option>
            <option value="DELIVERED">Delivered</option>
          </Select>

          <div className="flex rounded-lg bg-[#171717] border border-[#383838] p-0.5 text-xs">
            {(['monthly', 'weekly', 'daily', 'agenda'] as const).map(v => (
              <button
                key={v}
                onClick={() => setView(v)}
                className={`px-2.5 py-1 rounded-md capitalize font-medium ${
                  view === v ? 'bg-[#F4A261] text-[#111111]' : 'text-[#A3A3A3] hover:text-white'
                }`}
              >
                {v}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {loading ? (
        <LoadingState />
      ) : view === 'monthly' ? (
        <Card className="overflow-hidden">
          <div className="grid grid-cols-7 border-b border-[#383838] bg-[#1F1F1F] text-[11px] font-semibold text-[#A3A3A3] text-center py-2">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => (
              <div key={d}>{d}</div>
            ))}
          </div>
          <div className="grid grid-cols-7 divide-x divide-y divide-[#383838]">
            {monthGrid.map(day => {
              const dayEvents = events.filter(ev => ev.date === day);
              const isToday = day === todayIST();
              const isCurMonth = day.startsWith(currentMonth);
              return (
                <div
                  key={day}
                  className={`min-h-[96px] p-1.5 flex flex-col gap-1 ${
                    isCurMonth ? 'bg-[#242424]' : 'bg-[#1a1a1a] opacity-60'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className={`text-xs font-medium px-1.5 py-0.5 rounded ${
                        isToday ? 'bg-[#F4A261] text-[#111111] font-bold' : 'text-[#A3A3A3]'
                      }`}
                    >
                      {Number(day.slice(8))}
                    </span>
                    <button onClick={() => openNew(day)} className="text-[11px] text-[#737373] hover:text-[#F4A261]">
                      +
                    </button>
                  </div>
                  <div className="space-y-1 overflow-y-auto max-h-20">
                    {dayEvents.slice(0, 3).map(ev =>
                      ev.sourceType === 'SCHEDULE' ? (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={() => openEdit(ev)}
                          className={`w-full text-left block text-[10px] px-1.5 py-0.5 rounded border truncate cursor-pointer ${
                            EVENT_COLORS[ev.sourceType] || 'bg-[#2D2D2D] text-white border-[#383838]'
                          }`}
                          title={`${ev.title} (Click to Edit / Delete)`}
                        >
                          {ev.title}
                        </button>
                      ) : (
                        <Link
                          key={ev.id}
                          to={ev.orderId ? `/orders/${ev.orderId}` : '#'}
                          className={`block text-[10px] px-1.5 py-0.5 rounded border truncate ${
                            ev.isOverdue
                              ? 'bg-[#EF4444]/20 text-[#EF4444] border-[#EF4444]/40'
                              : EVENT_COLORS[ev.sourceType] || 'bg-[#2D2D2D] text-white border-[#383838]'
                          }`}
                          title={ev.title}
                        >
                          {ev.title}
                        </Link>
                      )
                    )}
                    {dayEvents.length > 3 && <div className="text-[10px] text-[#A3A3A3] px-1">+{dayEvents.length - 3} more</div>}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      ) : view === 'weekly' ? (
        <div className="grid grid-cols-1 md:grid-cols-7 gap-2">
          {monthGrid.map(day => {
            const dayEvents = events.filter(ev => ev.date === day);
            return (
              <Card key={day} className="p-2.5 space-y-2 min-h-[220px]">
                <div className="flex items-center justify-between border-b border-[#383838] pb-1.5">
                  <span className={`text-xs font-semibold ${day === todayIST() ? 'text-[#F4A261]' : 'text-white'}`}>
                    {formatDate(day)}
                  </span>
                  <button onClick={() => openNew(day)} className="text-xs text-[#F4A261]">+</button>
                </div>
                {dayEvents.length === 0 ? (
                  <p className="text-[11px] text-[#737373]">No bookings</p>
                ) : (
                  dayEvents.map(ev =>
                    ev.sourceType === 'SCHEDULE' ? (
                      <div
                        key={ev.id}
                        className={`p-2 rounded border text-xs space-y-1 ${
                          EVENT_COLORS[ev.sourceType] || 'bg-[#2D2D2D] border-[#383838]'
                        }`}
                      >
                        <div className="font-medium truncate">{ev.title}</div>
                        {ev.location && <div className="text-[10px] opacity-80 truncate">{ev.location}</div>}
                        <div className="flex items-center gap-2 pt-0.5 text-[10px]">
                          <button type="button" onClick={() => openEdit(ev)} className="hover:underline text-white cursor-pointer">
                            Edit
                          </button>
                          <button type="button" onClick={() => setDeleteTarget(ev)} className="hover:underline text-[#EF4444] cursor-pointer">
                            Delete
                          </button>
                        </div>
                      </div>
                    ) : (
                      <Link
                        key={ev.id}
                        to={ev.orderId ? `/orders/${ev.orderId}` : '#'}
                        className={`block p-2 rounded border text-xs space-y-0.5 ${
                          EVENT_COLORS[ev.sourceType] || 'bg-[#2D2D2D] border-[#383838]'
                        }`}
                      >
                        <div className="font-medium truncate">{ev.title}</div>
                        {ev.location && <div className="text-[10px] opacity-80 truncate">{ev.location}</div>}
                      </Link>
                    )
                  )
                )}
              </Card>
            );
          })}
        </div>
      ) : (
        <Card className="divide-y divide-[#383838]">
          {events.length === 0 ? (
            <EmptyState
              icon={CalIcon}
              title="No schedules in this range"
              description="Create an order or schedule to populate this calendar view."
            />
          ) : (
            events.map(ev => (
              <div key={ev.id} className="p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded border font-medium ${
                        EVENT_COLORS[ev.sourceType] || 'bg-[#2D2D2D] text-white border-[#383838]'
                      }`}
                    >
                      {ev.sourceType.replace(/_/g, ' ')}
                    </span>
                    <span className="text-sm font-medium text-white">{ev.title}</span>
                    {ev.isOverdue && <Badge tone="danger">Overdue</Badge>}
                  </div>
                  <div className="text-xs text-[#A3A3A3]">
                    {formatDate(ev.date)}
                    {ev.karigarName ? ` · Crew: ${ev.karigarName}` : ''}
                    {ev.location ? ` · ${ev.location}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {ev.status && <StatusBadge status={ev.status} />}
                  {ev.orderId && (
                    <Link to={`/orders/${ev.orderId}`} className="text-xs text-[#F4A261] hover:underline">
                      Open Order →
                    </Link>
                  )}
                  {ev.sourceType === 'SCHEDULE' && (
                    <>
                      <Button size="sm" variant="secondary" onClick={() => openEdit(ev)} title="Edit Schedule">
                        <Edit2 className="w-3.5 h-3.5" /> Edit
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => setDeleteTarget(ev)} title="Delete Schedule">
                        <Trash2 className="w-3.5 h-3.5" /> Delete
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </Card>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editingId ? 'Edit Schedule' : 'Add Schedule'}>
        <form onSubmit={handleSave} className="space-y-3">
          {conflictMsg && (
            <div className="p-2.5 rounded-lg bg-[#F59E0B]/15 border border-[#F59E0B]/40 text-xs text-[#F59E0B] space-y-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-medium">{conflictMsg}</div>
                  {conflictDetails.length > 0 && (
                    <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-[#FDE68A]">
                      {conflictDetails.map((c, idx) => (
                        <li key={`${c.source}-${idx}`}>{c.detail}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
              <label className="flex items-center gap-1.5 text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.allowConflict}
                  onChange={e => setForm({ ...form, allowConflict: e.target.checked })}
                  className="accent-[#F4A261]"
                />
                Override conflict warning and schedule anyway
              </label>
            </div>
          )}

          <Input
            label="Schedule Title *"
            required
            value={form.title}
            onChange={e => setForm({ ...form, title: e.target.value })}
            placeholder="e.g., Sound Setup at Tagore Hall"
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select label="Event Type" value={form.eventType} onChange={e => setForm({ ...form, eventType: e.target.value })}>
              <option value="CUSTOM_SCHEDULE">Custom Schedule</option>
              <option value="SITE_VISIT">Site Visit</option>
              <option value="MEETING">Client Meeting</option>
              <option value="MAINTENANCE">Equipment Maintenance</option>
              <option value="REMINDER">Reminder</option>
            </Select>
            <Input label="Location / Venue" value={form.location} onChange={e => setForm({ ...form, location: e.target.value })} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select label="Linked Order" value={form.orderId} onChange={e => setForm({ ...form, orderId: e.target.value })}>
              <option value="">-- Optional --</option>
              {orders.map(o => (
                <option key={o.id} value={o.id}>{o.order_code} · {o.title}</option>
              ))}
            </Select>
            <Select label="Assigned Karigar / Crew" value={form.karigarId} onChange={e => setForm({ ...form, karigarId: e.target.value })}>
              <option value="">-- Optional --</option>
              {karigars.map(k => (
                <option key={k.id} value={k.id}>{k.full_name} ({k.work_category || k.payment_type})</option>
              ))}
            </Select>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Input label="Start Date *" type="date" required value={form.startDate} onChange={e => setForm({ ...form, startDate: e.target.value })} />
            <Input label="Start Time" type="time" value={form.startTime} onChange={e => setForm({ ...form, startTime: e.target.value })} />
            <Input label="End Date *" type="date" required value={form.endDate} onChange={e => setForm({ ...form, endDate: e.target.value })} />
            <Input label="End Time" type="time" value={form.endTime} onChange={e => setForm({ ...form, endTime: e.target.value })} />
          </div>

          <Textarea label="Notes" rows={2} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} />

          <div className="flex items-center justify-between gap-2 pt-2">
            {editingId ? (
              <Button
                type="button"
                variant="danger"
                onClick={() => setDeleteTarget({ id: editingId, title: form.title, date: form.startDate })}
              >
                <Trash2 className="w-3.5 h-3.5" /> Delete Schedule
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
              <Button type="submit" loading={saving}>Save Schedule</Button>
            </div>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete Custom Schedule?"
        subtitle="This removes the custom calendar event permanently."
      >
        {deleteTarget && (
          <div className="space-y-4 text-xs">
            <div className="p-3 rounded-lg bg-[#171717] border border-[#383838] space-y-1">
              <div className="text-sm font-semibold text-white">{deleteTarget.title}</div>
              {deleteTarget.date && <div className="text-[#A3A3A3]">Date: {formatDate(deleteTarget.date)}</div>}
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setDeleteTarget(null)}>Cancel</Button>
              <Button type="button" variant="danger" loading={deleting} onClick={confirmDelete}>
                <Trash2 className="w-3.5 h-3.5" /> Confirm Delete
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
