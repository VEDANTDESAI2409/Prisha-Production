import React, { useEffect, useState } from 'react';
import { Speaker, Plus } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { formatDate, todayIST } from '../lib/format';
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

export function EquipmentPage() {
  const { showToast } = useToast();
  const [tab, setTab] = useState<'inventory' | 'movements'>('inventory');
  const [items, setItems] = useState<any[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [movements, setMovements] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    name: '',
    categoryId: '',
    trackingMode: 'INDIVIDUAL',
    serialNumber: '',
    totalQty: '1',
    maintenanceStatus: 'GOOD',
    notes: '',
  });

  const [moveModal, setMoveModal] = useState<{ open: boolean; item?: any }>({ open: false });
  const [moveForm, setMoveForm] = useState({
    movementType: 'ISSUE',
    quantity: '1',
    orderId: '',
    conditionOnReturn: 'GOOD',
    personName: 'Crew Lead',
    movementDate: todayIST(),
    notes: '',
  });
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const [eqRes, catRes, movRes, ordRes] = await Promise.all([
        api.get('/api/equipment'),
        api.get('/api/equipment/categories'),
        api.get('/api/equipment/movements'),
        api.get('/api/orders?limit=100'),
      ]);
      setItems(eqRes.equipment || []);
      const cats = catRes.categories || [];
      setCategories(cats);
      if (cats.length > 0 && !createForm.categoryId) {
        setCreateForm(prev => ({ ...prev, categoryId: cats[0].id }));
      }
      setMovements(movRes.movements || []);
      setOrders(ordRes.orders || []);
    } catch (err: any) {
      showToast(err.message || 'Failed to load equipment', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post('/api/equipment', {
        name: createForm.name,
        categoryId: createForm.categoryId,
        trackingMode: createForm.trackingMode,
        serialNumber: createForm.serialNumber || null,
        totalQty: Number(createForm.totalQty || 1),
        maintenanceStatus: createForm.maintenanceStatus,
        notes: createForm.notes || null,
      });
      showToast('Equipment added', 'success');
      setCreateOpen(false);
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to add equipment', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!moveModal.item) return;
    setSaving(true);
    try {
      await api.post('/api/equipment/movements', {
        equipmentId: moveModal.item.id,
        movementType: moveForm.movementType,
        quantity: Number(moveForm.quantity || 1),
        orderId: moveForm.orderId || null,
        conditionOnReturn: moveForm.movementType === 'RETURN' ? moveForm.conditionOnReturn : null,
        personName: moveForm.personName,
        movementDate: moveForm.movementDate,
        notes: moveForm.notes || null,
      });
      showToast('Equipment movement recorded', 'success');
      setMoveModal({ open: false });
      load();
    } catch (err: any) {
      showToast(err.message || 'Action failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Equipment & Gear"
        subtitle="Individual serial, bulk quantity & hybrid gear tracking with order issue/return & maintenance history"
        actions={
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="w-4 h-4" /> Add Equipment
          </Button>
        }
      />

      <div className="flex gap-1 bg-[#111111] p-1 rounded-lg border border-[#383838] w-fit text-xs">
        <button
          onClick={() => setTab('inventory')}
          className={`px-3 py-1.5 rounded-md font-medium ${tab === 'inventory' ? 'bg-[#F4A261] text-[#111111]' : 'text-[#A3A3A3]'}`}
        >
          Gear Inventory ({items.length})
        </button>
        <button
          onClick={() => setTab('movements')}
          className={`px-3 py-1.5 rounded-md font-medium ${tab === 'movements' ? 'bg-[#F4A261] text-[#111111]' : 'text-[#A3A3A3]'}`}
        >
          Issue / Return Log ({movements.length})
        </button>
      </div>

      {loading ? (
        <LoadingState />
      ) : tab === 'inventory' ? (
        items.length === 0 ? (
          <EmptyState icon={Speaker} title="No equipment yet" description="Add cameras, sound consoles, lights, LED walls, cables, or truss gear." />
        ) : (
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#383838] bg-[#1F1F1F] text-[#A3A3A3] uppercase text-[11px]">
                    <th className="py-2.5 px-3">Equipment</th>
                    <th className="py-2.5 px-3">Mode</th>
                    <th className="py-2.5 px-3 text-right">Total</th>
                    <th className="py-2.5 px-3 text-right">Available</th>
                    <th className="py-2.5 px-3 text-right">Issued</th>
                    <th className="py-2.5 px-3 text-right">Dmg / Lost</th>
                    <th className="py-2.5 px-3">Maint Status</th>
                    <th className="py-2.5 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#383838]">
                  {items.map(eq => (
                    <tr key={eq.id} className="hover:bg-[#2D2D2D]/50">
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-white">
                          {eq.name} <DemoBadge isDemo={eq.is_demo} />
                        </div>
                        <div className="text-[11px] text-[#737373]">
                          {eq.equipment_code} · {eq.category_name} {eq.serial_number ? `· SN: ${eq.serial_number}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3"><Badge>{eq.tracking_mode}</Badge></td>
                      <td className="py-2.5 px-3 text-right text-white">{eq.total_qty}</td>
                      <td className="py-2.5 px-3 text-right font-semibold text-[#22C55E]">{eq.available_qty}</td>
                      <td className="py-2.5 px-3 text-right text-[#F4A261]">{eq.issued_qty}</td>
                      <td className="py-2.5 px-3 text-right text-[#EF4444]">
                        {Number(eq.damaged_qty || 0) + Number(eq.lost_qty || 0)}
                      </td>
                      <td className="py-2.5 px-3">
                        <Badge tone={eq.maintenance_status === 'GOOD' ? 'success' : eq.maintenance_status === 'NEEDS_MAINTENANCE' ? 'warning' : 'danger'}>
                          {eq.maintenance_status}
                        </Badge>
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <div className="inline-flex gap-1">
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              setMoveForm({
                                movementType: 'ISSUE',
                                quantity: '1',
                                orderId: '',
                                conditionOnReturn: 'GOOD',
                                personName: 'Crew Lead',
                                movementDate: todayIST(),
                                notes: '',
                              });
                              setMoveModal({ open: true, item: eq });
                            }}
                          >
                            Issue
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setMoveForm({
                                movementType: 'RETURN',
                                quantity: '1',
                                orderId: '',
                                conditionOnReturn: 'GOOD',
                                personName: 'Crew Lead',
                                movementDate: todayIST(),
                                notes: '',
                              });
                              setMoveModal({ open: true, item: eq });
                            }}
                          >
                            Return / Status
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#383838] bg-[#1F1F1F] text-[#A3A3A3]">
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Equipment</th>
                  <th className="py-2.5 px-3">Movement</th>
                  <th className="py-2.5 px-3 text-right">Qty</th>
                  <th className="py-2.5 px-3">Order</th>
                  <th className="py-2.5 px-3">Person / Condition</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#383838]">
                {movements.map(mv => (
                  <tr key={mv.id}>
                    <td className="py-2 px-3 text-[#A3A3A3]">{formatDate(mv.movement_date)}</td>
                    <td className="py-2 px-3 text-white font-medium">{mv.equipment_name}</td>
                    <td className="py-2 px-3"><Badge>{mv.movement_type}</Badge></td>
                    <td className="py-2 px-3 text-right text-white">{mv.quantity}</td>
                    <td className="py-2 px-3 text-[#F4A261]">{mv.order_code || '—'}</td>
                    <td className="py-2 px-3 text-[#A3A3A3]">
                      {mv.person_name} {mv.condition_on_return ? `· ${mv.condition_on_return}` : ''} {mv.notes ? `· ${mv.notes}` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Add Equipment">
        <form onSubmit={handleCreate} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Equipment Name *" required value={createForm.name} onChange={e => setCreateForm({ ...createForm, name: e.target.value })} />
            <Select label="Category *" required value={createForm.categoryId} onChange={e => setCreateForm({ ...createForm, categoryId: e.target.value })}>
              {categories.map(c => <option key={c.id} value={c.id}>{c.name} ({c.tracking_mode})</option>)}
            </Select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Select label="Tracking Mode" value={createForm.trackingMode} onChange={e => setCreateForm({ ...createForm, trackingMode: e.target.value })}>
              <option value="INDIVIDUAL">Individual (Serial)</option>
              <option value="QUANTITY">Quantity (Bulk)</option>
              <option value="HYBRID">Hybrid</option>
            </Select>
            <Input label="Serial Number" value={createForm.serialNumber} onChange={e => setCreateForm({ ...createForm, serialNumber: e.target.value })} />
            <Input label="Total Qty *" type="number" min="1" value={createForm.totalQty} onChange={e => setCreateForm({ ...createForm, totalQty: e.target.value })} />
          </div>
          <Textarea label="Notes" rows={2} value={createForm.notes} onChange={e => setCreateForm({ ...createForm, notes: e.target.value })} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>Save Equipment</Button>
          </div>
        </form>
      </Modal>

      <Modal open={moveModal.open} onClose={() => setMoveModal({ open: false })} title={`Gear Action — ${moveModal.item?.name || ''}`}>
        <form onSubmit={handleAction} className="space-y-3">
          <div className="p-2.5 rounded-lg bg-[#171717] border border-[#383838] text-xs flex justify-between">
            <span>Available: <strong className="text-[#22C55E]">{moveModal.item?.available_qty}</strong></span>
            <span>Issued: <strong className="text-[#F4A261]">{moveModal.item?.issued_qty}</strong></span>
            <span>Status: <strong>{moveModal.item?.maintenance_status}</strong></span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select label="Action" value={moveForm.movementType} onChange={e => setMoveForm({ ...moveForm, movementType: e.target.value })}>
              <option value="ISSUE">Issue to Order</option>
              <option value="RETURN">Return from Order</option>
              <option value="MAINTENANCE_OUT">Send to Maintenance</option>
              <option value="MAINTENANCE_IN">Return from Maintenance</option>
              <option value="MARK_DAMAGED">Mark Damaged</option>
              <option value="MARK_LOST">Mark Lost</option>
              <option value="ADD_STOCK">Add Units</option>
            </Select>
            <Input label="Quantity *" type="number" min="1" required value={moveForm.quantity} onChange={e => setMoveForm({ ...moveForm, quantity: e.target.value })} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select label="Order (For Issue/Return)" value={moveForm.orderId} onChange={e => setMoveForm({ ...moveForm, orderId: e.target.value })}>
              <option value="">-- Select Order --</option>
              {orders.map(o => <option key={o.id} value={o.id}>{o.order_code} · {o.title}</option>)}
            </Select>
            {moveForm.movementType === 'RETURN' && (
              <Select label="Condition on Return" value={moveForm.conditionOnReturn} onChange={e => setMoveForm({ ...moveForm, conditionOnReturn: e.target.value })}>
                <option value="GOOD">Good</option>
                <option value="MINOR_WEAR">Minor Wear</option>
                <option value="DAMAGED">Damaged</option>
                <option value="LOST">Lost</option>
              </Select>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Date *" type="date" required value={moveForm.movementDate} onChange={e => setMoveForm({ ...moveForm, movementDate: e.target.value })} />
            <Input label="Person Handling *" required value={moveForm.personName} onChange={e => setMoveForm({ ...moveForm, personName: e.target.value })} />
          </div>
          <Textarea label="Notes" rows={2} value={moveForm.notes} onChange={e => setMoveForm({ ...moveForm, notes: e.target.value })} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setMoveModal({ open: false })}>Cancel</Button>
            <Button type="submit" loading={saving}>Record Action</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
