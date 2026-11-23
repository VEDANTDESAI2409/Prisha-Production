import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckSquare, Plus, MessageSquarePlus, Trash2 } from 'lucide-react';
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

export function WorkProgressPage() {
  const { showToast } = useToast();
  const [tasks, setTasks] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [karigars, setKarigars] = useState<any[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [noteTask, setNoteTask] = useState<any>(null);
  const [noteText, setNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<any>(null);
  const [deleting, setDeleting] = useState(false);
  const [form, setForm] = useState({
    orderId: '',
    karigarId: '',
    title: '',
    startDate: todayIST(),
    expectedCompletionDate: todayIST(),
    progressPercent: '0',
    status: 'PENDING',
    initialNote: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams();
      if (statusFilter) q.set('status', statusFilter);
      const [taskRes, ordRes, karRes] = await Promise.all([
        api.get(`/api/tasks?${q}`),
        api.get('/api/orders?limit=100'),
        api.get('/api/karigars?status=active'),
      ]);
      setTasks(taskRes.tasks || []);
      setOrders(ordRes.orders || []);
      setKarigars(karRes.karigars || []);
    } catch (err: any) {
      showToast(err.message || 'Failed to load tasks', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [statusFilter]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post('/api/tasks', {
        orderId: form.orderId,
        karigarId: form.karigarId || null,
        title: form.title,
        startDate: form.startDate,
        expectedCompletionDate: form.expectedCompletionDate,
        progressPercent: Number(form.progressPercent || 0),
        status: form.status,
        initialNote: form.initialNote || undefined,
      });
      showToast('Task created', 'success');
      setModalOpen(false);
      setForm({
        orderId: '',
        karigarId: '',
        title: '',
        startDate: todayIST(),
        expectedCompletionDate: todayIST(),
        progressPercent: '0',
        status: 'PENDING',
        initialNote: '',
      });
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to create task', 'error');
    } finally {
      setSaving(false);
    }
  };

  const quickUpdateProgress = async (task: any, pct: number) => {
    try {
      const status = pct >= 100 ? 'COMPLETED' : pct > 0 ? 'IN_PROGRESS' : 'PENDING';
      await api.put(`/api/tasks/${task.id}`, {
        progressPercent: pct,
        status,
      });
      showToast(`Updated "${task.title}" to ${pct}%`, 'success');
      load();
    } catch (err: any) {
      showToast(err.message || 'Update failed', 'error');
    }
  };

  const handleAppendNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteTask || !noteText.trim()) return;
    setSavingNote(true);
    try {
      await api.put(`/api/tasks/${noteTask.id}`, {
        appendNote: noteText.trim(),
      });
      showToast('Daily note appended', 'success');
      setNoteText('');
      setNoteTask(null);
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to append note', 'error');
    } finally {
      setSavingNote(false);
    }
  };

  const confirmDeleteTask = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(`/api/tasks/${deleteTarget.id}`);
      showToast(`Task "${deleteTarget.title}" deleted`, 'info');
      setDeleteTarget(null);
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to delete task', 'error');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Work Progress & Tasks"
        subtitle="Track production stages, crew assignments, daily notes, and 0–100% task completion across orders"
        actions={
          <Button size="sm" onClick={() => setModalOpen(true)}>
            <Plus className="w-4 h-4" /> New Task
          </Button>
        }
      />

      <Card className="p-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5 text-xs">
          {['', 'PENDING', 'IN_PROGRESS', 'COMPLETED', 'BLOCKED'].map(s => (
            <button
              key={s}
              onClick={() => setStatusFilter(s)}
              className={`px-3 py-1 rounded-lg border ${
                statusFilter === s
                  ? 'bg-[#F4A261] text-[#111111] border-[#F4A261] font-semibold'
                  : 'bg-[#171717] text-[#A3A3A3] border-[#383838] hover:text-white'
              }`}
            >
              {s ? s.replace(/_/g, ' ') : 'All Tasks'}
            </button>
          ))}
        </div>
      </Card>

      {loading ? (
        <LoadingState />
      ) : tasks.length === 0 ? (
        <EmptyState icon={CheckSquare} title="No tasks found" description="Create production tasks linked to your active orders." />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {tasks.map(t => (
            <Card key={t.id} className="p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">{t.title}</h3>
                  <div className="text-xs text-[#A3A3A3] mt-0.5">
                    <Link to={`/orders/${t.order_id}`} className="text-[#F4A261] hover:underline">
                      {t.order_code} · {t.order_title}
                    </Link>
                    {t.karigar_name ? ` · ${t.karigar_name}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {t.isOverdue && <Badge tone="danger">Overdue</Badge>}
                  <StatusBadge status={t.status} />
                </div>
              </div>

              <div className="flex items-center justify-between text-xs text-[#A3A3A3]">
                <span>Start: {formatDate(t.start_date)}</span>
                <span>Target: {formatDate(t.expected_completion_date)}</span>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-[#A3A3A3]">Completion</span>
                  <span className="font-semibold text-white">{t.progress_percent}%</span>
                </div>
                <div className="h-2 bg-[#171717] rounded-full overflow-hidden border border-[#383838]">
                  <div className="h-full bg-[#F4A261]" style={{ width: `${t.progress_percent}%` }} />
                </div>
              </div>

              {t.dailyNotes?.length > 0 && (
                <div className="text-xs text-[#A3A3A3] bg-[#171717] p-2 rounded border border-[#383838] space-y-0.5">
                  {t.dailyNotes.slice(-2).map((n: any, idx: number) => (
                    <div key={idx}>
                      <span className="text-[#737373]">{n.date}:</span> {n.note}
                    </div>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex gap-1">
                  {[0, 25, 50, 75, 100].map(pct => (
                    <button
                      key={pct}
                      onClick={() => quickUpdateProgress(t, pct)}
                      className={`px-2 py-0.5 rounded text-[11px] border ${
                        t.progress_percent === pct
                          ? 'bg-[#F4A261] text-[#111111] border-[#F4A261] font-semibold'
                          : 'bg-[#171717] text-[#A3A3A3] border-[#383838] hover:text-white'
                      }`}
                    >
                      {pct}%
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setNoteTask(t);
                      setNoteText('');
                    }}
                    title="View / Append Daily Notes"
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5" /> Notes ({t.dailyNotes?.length || 0})
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => setDeleteTarget(t)}
                    title="Delete Task"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Create Work Task">
        <form onSubmit={handleCreate} className="space-y-3">
          <Select label="Order *" required value={form.orderId} onChange={e => setForm({ ...form, orderId: e.target.value })}>
            <option value="">Select Order...</option>
            {orders.map(o => (
              <option key={o.id} value={o.id}>{o.order_code} · {o.title}</option>
            ))}
          </Select>
          <Input label="Task Title *" required value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="e.g., Stage Truss Rigging" />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select label="Assign Karigar / Crew" value={form.karigarId} onChange={e => setForm({ ...form, karigarId: e.target.value })}>
              <option value="">-- Unassigned --</option>
              {karigars.map(k => (
                <option key={k.id} value={k.id}>{k.full_name} ({k.work_category || k.payment_type})</option>
              ))}
            </Select>
            <Input label="Initial Progress (%)" type="number" min="0" max="100" value={form.progressPercent} onChange={e => setForm({ ...form, progressPercent: e.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Input label="Start Date" type="date" value={form.startDate} onChange={e => setForm({ ...form, startDate: e.target.value })} />
            <Input label="Expected Completion" type="date" value={form.expectedCompletionDate} onChange={e => setForm({ ...form, expectedCompletionDate: e.target.value })} />
          </div>
          <Textarea label="Initial Daily Note" rows={2} value={form.initialNote} onChange={e => setForm({ ...form, initialNote: e.target.value })} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>Create Task</Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(noteTask)}
        onClose={() => setNoteTask(null)}
        title={`Daily Notes — ${noteTask?.title || ''}`}
        subtitle={noteTask ? `${noteTask.order_code} · ${noteTask.order_title}` : undefined}
      >
        {noteTask && (
          <div className="space-y-4">
            <div className="space-y-1.5 max-h-52 overflow-y-auto">
              {noteTask.dailyNotes?.length ? (
                noteTask.dailyNotes.map((n: any, idx: number) => (
                  <div key={idx} className="p-2.5 rounded-lg bg-[#171717] border border-[#383838] text-xs">
                    <span className="text-[#F4A261] font-mono mr-2">{n.date}</span>
                    <span className="text-white">{n.note}</span>
                  </div>
                ))
              ) : (
                <p className="text-xs text-[#737373] py-3 text-center">No daily notes recorded yet for this task.</p>
              )}
            </div>
            <form onSubmit={handleAppendNote} className="space-y-3 pt-2 border-t border-[#383838]">
              <Textarea
                label="Append Daily Note *"
                required
                rows={2}
                value={noteText}
                onChange={e => setNoteText(e.target.value)}
                placeholder="e.g., Soldering completed, awaiting final DMX test..."
              />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setNoteTask(null)}>Close</Button>
                <Button type="submit" loading={savingNote}>Append Note</Button>
              </div>
            </form>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete Work Task?"
        subtitle="Remove this production task from the order work progress tracker."
      >
        {deleteTarget && (
          <div className="space-y-4 text-xs">
            <div className="p-3 rounded-lg bg-[#171717] border border-[#383838] space-y-1">
              <div className="text-sm font-semibold text-white">{deleteTarget.title}</div>
              <div className="text-[#A3A3A3]">
                {deleteTarget.order_code} · {deleteTarget.progress_percent}% ({deleteTarget.status})
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setDeleteTarget(null)}>Cancel</Button>
              <Button type="button" variant="danger" loading={deleting} onClick={confirmDeleteTask}>
                <Trash2 className="w-3.5 h-3.5" /> Confirm Delete
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
