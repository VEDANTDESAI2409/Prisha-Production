import React, { useEffect, useState } from 'react';
import { Package, Plus, AlertTriangle, ArrowDownUp } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { formatDate, formatPaise, rupeesInputToPaise, todayIST } from '../lib/format';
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

export function MaterialsPage() {
  const { showToast } = useToast();
  const [tab, setTab] = useState<'catalog' | 'movements'>('catalog');
  const [materials, setMaterials] = useState<any[]>([]);
  const [movements, setMovements] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [units, setUnits] = useState<string[]>(['pcs', 'mtr', 'kg', 'roll', 'box', 'set', 'sqft', 'ltr']);
  const [matCategories, setMatCategories] = useState<string[]>(['Stage & Decor', 'Audio & Cables', 'Packaging', 'Lighting Consumables', 'General']);
  const [loading, setLoading] = useState(true);

  const [newOpen, setNewOpen] = useState(false);
  const [newForm, setNewForm] = useState({
    name: '',
    category: 'Stage & Decor',
    unit: 'pcs',
    availableQty: '0',
    minStockLevel: '5',
    costPerUnitInr: '100',
    notes: '',
  });

  const [moveModal, setMoveModal] = useState<{ open: boolean; material?: any }>({ open: false });
  const [moveForm, setMoveForm] = useState({
    movementType: 'STOCK_IN',
    sourcePool: 'AVAILABLE',
    quantity: '1',
    unitCostInr: '',
    orderId: '',
    movementDate: todayIST(),
    personName: 'Admin',
    notes: '',
  });
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const [matRes, movRes, ordRes, setRes] = await Promise.all([
        api.get('/api/materials'),
        api.get('/api/materials/movements'),
        api.get('/api/orders?limit=100'),
        api.get('/api/settings'),
      ]);
      setMaterials(matRes.materials || []);
      setMovements(movRes.movements || []);
      setOrders(ordRes.orders || []);
      if (setRes.settings?.units?.length) setUnits(setRes.settings.units);
      if (setRes.settings?.materialCategories?.length) setMatCategories(setRes.settings.materialCategories);
    } catch (err: any) {
      showToast(err.message || 'Failed to load materials', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleCreateMaterial = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post('/api/materials', {
        name: newForm.name,
        category: newForm.category,
        unit: newForm.unit,
        availableQty: Number(newForm.availableQty || 0),
        minStockLevel: Number(newForm.minStockLevel || 0),
        costPerUnitPaise: rupeesInputToPaise(newForm.costPerUnitInr),
        notes: newForm.notes || undefined,
      });
      showToast('Material created', 'success');
      setNewOpen(false);
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to create material', 'error');
    } finally {
      setSaving(false);
    }
  };

  const openMovement = (mat: any, defaultType = 'STOCK_IN') => {
    setMoveForm({
      movementType: defaultType,
      sourcePool: defaultType === 'CONSUMED' && Number(mat.issued_qty) > 0 ? 'ISSUED' : 'AVAILABLE',
      quantity: '1',
      unitCostInr: String((Number(mat.cost_per_unit_paise || 0) / 100).toFixed(2)),
      orderId: '',
      movementDate: todayIST(),
      personName: 'Store Admin',
      notes: '',
    });
    setMoveModal({ open: true, material: mat });
  };

  const handleMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!moveModal.material) return;
    setSaving(true);
    try {
      await api.post('/api/materials/movements', {
        materialId: moveModal.material.id,
        movementType: moveForm.movementType,
        sourcePool: moveForm.sourcePool,
        quantity: Number(moveForm.quantity),
        unitCostPaise: rupeesInputToPaise(moveForm.unitCostInr),
        orderId: moveForm.orderId || null,
        movementDate: moveForm.movementDate,
        personName: moveForm.personName,
        notes: moveForm.notes || null,
      });
      showToast('Stock movement recorded', 'success');
      setMoveModal({ open: false });
      load();
    } catch (err: any) {
      showToast(err.message || 'Stock movement failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Materials & Inventory"
        subtitle="Track Stock In, Issue to Order, Return Unused, Consumed, and Damaged/Lost without negative stock errors"
        actions={
          <Button size="sm" onClick={() => setNewOpen(true)}>
            <Plus className="w-4 h-4" /> Add Material
          </Button>
        }
      />

      <div className="flex gap-1 bg-[#111111] p-1 rounded-lg border border-[#383838] w-fit text-xs">
        <button
          onClick={() => setTab('catalog')}
          className={`px-3 py-1.5 rounded-md font-medium ${tab === 'catalog' ? 'bg-[#F4A261] text-[#111111]' : 'text-[#A3A3A3]'}`}
        >
          Material Stock ({materials.length})
        </button>
        <button
          onClick={() => setTab('movements')}
          className={`px-3 py-1.5 rounded-md font-medium ${tab === 'movements' ? 'bg-[#F4A261] text-[#111111]' : 'text-[#A3A3A3]'}`}
        >
          Movement Ledger ({movements.length})
        </button>
      </div>

      {loading ? (
        <LoadingState />
      ) : tab === 'catalog' ? (
        materials.length === 0 ? (
          <EmptyState icon={Package} title="No materials yet" description="Add raw materials, decor consumables, cables, or packaging items." />
        ) : (
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#383838] bg-[#1F1F1F] text-[#A3A3A3] uppercase text-[11px]">
                    <th className="py-2.5 px-3">Material</th>
                    <th className="py-2.5 px-3">Category</th>
                    <th className="py-2.5 px-3 text-right">Available</th>
                    <th className="py-2.5 px-3 text-right">Issued (Not Consumed)</th>
                    <th className="py-2.5 px-3 text-right">Min Alert</th>
                    <th className="py-2.5 px-3 text-right">Unit Cost</th>
                    <th className="py-2.5 px-3 text-right">Stock Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#383838]">
                  {materials.map(m => {
                    const low = Number(m.available_qty) <= Number(m.min_stock_level);
                    return (
                      <tr key={m.id} className="hover:bg-[#2D2D2D]/50">
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-white">
                            {m.name} <DemoBadge isDemo={m.is_demo} />
                          </div>
                          <div className="text-[11px] text-[#737373] font-mono">{m.material_code}</div>
                        </td>
                        <td className="py-2.5 px-3 text-[#A3A3A3]">{m.category}</td>
                        <td className="py-2.5 px-3 text-right">
                          <span className={`font-semibold ${low ? 'text-[#EF4444]' : 'text-[#22C55E]'}`}>
                            {m.available_qty} {m.unit}
                          </span>
                          {low && (
                            <span className="ml-1.5 inline-flex items-center text-[10px] text-[#EF4444]">
                              <AlertTriangle className="w-3 h-3" /> Low
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right text-[#F4A261]">{m.issued_qty} {m.unit}</td>
                        <td className="py-2.5 px-3 text-right text-[#A3A3A3]">{m.min_stock_level} {m.unit}</td>
                        <td className="py-2.5 px-3 text-right text-white">{formatPaise(m.cost_per_unit_paise)}</td>
                        <td className="py-2.5 px-3 text-right">
                          <div className="inline-flex gap-1">
                            <Button size="sm" variant="secondary" onClick={() => openMovement(m, 'STOCK_IN')}>+ In</Button>
                            <Button size="sm" variant="secondary" onClick={() => openMovement(m, 'ISSUED')}>Issue</Button>
                            <Button size="sm" variant="ghost" onClick={() => openMovement(m, 'CONSUMED')}>Consume</Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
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
                  <th className="py-2.5 px-3">Material</th>
                  <th className="py-2.5 px-3">Movement</th>
                  <th className="py-2.5 px-3 text-right">Qty</th>
                  <th className="py-2.5 px-3">Order</th>
                  <th className="py-2.5 px-3">Person</th>
                  <th className="py-2.5 px-3 text-right">Cost Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#383838]">
                {movements.map(mv => (
                  <tr key={mv.id}>
                    <td className="py-2 px-3 text-[#A3A3A3]">{formatDate(mv.movement_date)}</td>
                    <td className="py-2 px-3 text-white font-medium">{mv.material_name}</td>
                    <td className="py-2 px-3"><Badge>{mv.movement_type}</Badge></td>
                    <td className="py-2 px-3 text-right text-white">{mv.quantity} {mv.unit}</td>
                    <td className="py-2 px-3 text-[#F4A261]">{mv.order_code || '—'}</td>
                    <td className="py-2 px-3 text-[#A3A3A3]">{mv.person_name}</td>
                    <td className="py-2 px-3 text-right text-white">{formatPaise(mv.total_cost_paise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={newOpen} onClose={() => setNewOpen(false)} title="Add Material to Catalog">
        <form onSubmit={handleCreateMaterial} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Material Name *" required value={newForm.name} onChange={e => setNewForm({ ...newForm, name: e.target.value })} />
            <Select label="Category *" value={newForm.category} onChange={e => setNewForm({ ...newForm, category: e.target.value })}>
              {matCategories.map(c => <option key={c} value={c}>{c}</option>)}
              {!matCategories.includes(newForm.category) && <option value={newForm.category}>{newForm.category}</option>}
            </Select>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Select label="Unit" value={newForm.unit} onChange={e => setNewForm({ ...newForm, unit: e.target.value })}>
              {units.map(u => <option key={u} value={u}>{u}</option>)}
            </Select>
            <Input label="Opening Stock" type="number" step="0.01" value={newForm.availableQty} onChange={e => setNewForm({ ...newForm, availableQty: e.target.value })} />
            <Input label="Min Alert Level" type="number" step="0.01" value={newForm.minStockLevel} onChange={e => setNewForm({ ...newForm, minStockLevel: e.target.value })} />
            <Input label="Cost/Unit (₹)" type="number" step="0.01" value={newForm.costPerUnitInr} onChange={e => setNewForm({ ...newForm, costPerUnitInr: e.target.value })} />
          </div>
          <Textarea label="Notes" rows={2} value={newForm.notes} onChange={e => setNewForm({ ...newForm, notes: e.target.value })} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setNewOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saving}>Save Material</Button>
          </div>
        </form>
      </Modal>

      <Modal open={moveModal.open} onClose={() => setMoveModal({ open: false })} title={`Stock Movement — ${moveModal.material?.name || ''}`}>
        <form onSubmit={handleMovement} className="space-y-3">
          <div className="p-2.5 rounded-lg bg-[#171717] border border-[#383838] text-xs flex justify-between">
            <span>Available: <strong className="text-[#22C55E]">{moveModal.material?.available_qty} {moveModal.material?.unit}</strong></span>
            <span>Issued Pool: <strong className="text-[#F4A261]">{moveModal.material?.issued_qty} {moveModal.material?.unit}</strong></span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select label="Movement Type" value={moveForm.movementType} onChange={e => setMoveForm({ ...moveForm, movementType: e.target.value })}>
              <option value="STOCK_IN">Stock In (Purchase / Addition)</option>
              <option value="ISSUED">Issue to Order (Leaves Shelf)</option>
              <option value="RETURNED_UNUSED">Return Unused to Warehouse</option>
              <option value="CONSUMED">Mark Consumed (Charged to Order P&L)</option>
              <option value="DAMAGED">Damaged</option>
              <option value="LOST">Lost</option>
            </Select>
            <Input label="Quantity *" type="number" step="0.01" min="0.01" required value={moveForm.quantity} onChange={e => setMoveForm({ ...moveForm, quantity: e.target.value })} />
          </div>
          {['CONSUMED', 'DAMAGED', 'LOST'].includes(moveForm.movementType) && (
            <Select label="Deduct From Pool" value={moveForm.sourcePool} onChange={e => setMoveForm({ ...moveForm, sourcePool: e.target.value })}>
              <option value="ISSUED">Issued Pool (Already issued to site/order)</option>
              <option value="AVAILABLE">Available Warehouse Shelf</option>
            </Select>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Unit Cost (₹)" type="number" step="0.01" value={moveForm.unitCostInr} onChange={e => setMoveForm({ ...moveForm, unitCostInr: e.target.value })} />
            <Select label="Order (Required for Issue/Return/Consume)" value={moveForm.orderId} onChange={e => setMoveForm({ ...moveForm, orderId: e.target.value })}>
              <option value="">-- Select Order --</option>
              {orders.map(o => <option key={o.id} value={o.id}>{o.order_code} · {o.title}</option>)}
            </Select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Date *" type="date" required value={moveForm.movementDate} onChange={e => setMoveForm({ ...moveForm, movementDate: e.target.value })} />
            <Input label="Person Receiving / Returning *" required value={moveForm.personName} onChange={e => setMoveForm({ ...moveForm, personName: e.target.value })} />
          </div>
          <Textarea label="Notes" rows={2} value={moveForm.notes} onChange={e => setMoveForm({ ...moveForm, notes: e.target.value })} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setMoveModal({ open: false })}>Cancel</Button>
            <Button type="submit" loading={saving}><ArrowDownUp className="w-4 h-4" /> Submit Movement</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
