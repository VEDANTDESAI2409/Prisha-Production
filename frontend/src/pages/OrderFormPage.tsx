import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Plus, Trash2, Youtube, Sparkles, Package, Wrench, Layers, UserPlus } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import {
  formatINR,
  ORDER_SOURCE_LABELS,
  ORDER_STATUS_FLOW,
  ORDER_STATUS_LABELS,
  paiseToRupeesInput,
  PRIORITY_LABELS,
  rupeesInputToPaise,
  todayIST,
} from '../lib/format';
import { Button, Card, Input, LoadingState, Modal, PageHeader, Select, Textarea } from '../components/ui/Primitives';

const ORDER_TYPES = [
  { key: 'YOUTUBE_LIVE', label: 'YouTube Live Order', desc: 'Live stream orders & variants', icon: Youtube },
  { key: 'PRODUCT', label: 'Product Order', desc: 'Standard retail / custom goods', icon: Package },
  { key: 'SERVICE', label: 'Service / Work Order', desc: 'Installation, repair or custom job', icon: Wrench },
  { key: 'EVENT_PRODUCTION', label: 'Event / Production', desc: 'Sound, lighting, stage & crew', icon: Sparkles },
  { key: 'CUSTOM', label: 'Custom Order', desc: 'Bespoke fabrication or mixed', icon: Layers },
] as const;

interface OrderItemDraft {
  itemName: string;
  description: string;
  variant: string;
  quantity: string;
  unit: string;
  unitPriceInr: string;
}

export function OrderFormPage() {
  const { id } = useParams();
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const { showToast } = useToast();

  const [loading, setLoading] = useState(isEdit);
  const [submitting, setSubmitting] = useState(false);
  const [customers, setCustomers] = useState<any[]>([]);
  const [settings, setSettings] = useState<any>(null);

  // Quick customer creation modal
  const [custModalOpen, setCustModalOpen] = useState(false);
  const [newCustName, setNewCustName] = useState('');
  const [newCustMobile, setNewCustMobile] = useState('');
  const [newCustCity, setNewCustCity] = useState('');
  const [savingCust, setSavingCust] = useState(false);

  // Form fields
  const [orderType, setOrderType] = useState<string>('YOUTUBE_LIVE');
  const [customerId, setCustomerId] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [orderCategory, setOrderCategory] = useState('');
  const [orderSource, setOrderSource] = useState('YOUTUBE_LIVE');
  const [orderDate, setOrderDate] = useState(todayIST());
  const [dueDate, setDueDate] = useState(todayIST());
  const [priority, setPriority] = useState('MEDIUM');
  const [status, setStatus] = useState('NEW');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [agreedTotalInr, setAgreedTotalInr] = useState('');
  const [manualTotalOverride, setManualTotalOverride] = useState(false);
  const [estimatedCostInr, setEstimatedCostInr] = useState('');
  const [advanceReceivedInr, setAdvanceReceivedInr] = useState('');
  const [advancePaymentMethod, setAdvancePaymentMethod] = useState('UPI');
  const [advancePaymentRef, setAdvancePaymentRef] = useState('');
  const [specialInstructions, setSpecialInstructions] = useState('');
  const [internalNotes, setInternalNotes] = useState('');

  // YouTube Live specific
  const [ytLiveSessionName, setYtLiveSessionName] = useState('');
  const [ytLiveSessionDate, setYtLiveSessionDate] = useState(todayIST());
  const [ytLiveOrderRef, setYtLiveOrderRef] = useState('');
  const [ytProductVariant, setYtProductVariant] = useState('');
  const [ytCustomerConfirmed, setYtCustomerConfirmed] = useState(false);
  const [ytDispatchDetails, setYtDispatchDetails] = useState('');

  // Event / Production specific
  const [eventName, setEventName] = useState('');
  const [eventDate, setEventDate] = useState(todayIST());
  const [eventVenue, setEventVenue] = useState('');
  const [eventType, setEventType] = useState('');
  const [setupRequirements, setSetupRequirements] = useState('');
  const [soundRequirements, setSoundRequirements] = useState('');
  const [lightingRequirements, setLightingRequirements] = useState('');
  const [stageDecorRequirements, setStageDecorRequirements] = useState('');
  const [crewRequirements, setCrewRequirements] = useState('');
  const [equipmentRequirements, setEquipmentRequirements] = useState('');

  const [items, setItems] = useState<OrderItemDraft[]>([
    { itemName: '', description: '', variant: '', quantity: '1', unit: 'pcs', unitPriceInr: '' },
  ]);

  useEffect(() => {
    Promise.all([api.get('/api/customers', { status: 'active' }), api.get('/api/settings')])
      .then(([cRes, sRes]) => {
        setCustomers(cRes.customers || []);
        setSettings(sRes.settings);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    api
      .get(`/api/orders/${id}`)
      .then(res => {
        const o = res.order;
        setOrderType(o.order_type);
        setCustomerId(o.customer_id);
        setOrderCategory(o.order_category || '');
        setOrderSource(o.order_source);
        setOrderDate(o.order_date);
        setDueDate(o.due_date);
        setPriority(o.priority);
        setStatus(o.status);
        setTitle(o.title);
        setDescription(o.description || '');
        setAgreedTotalInr(paiseToRupeesInput(o.agreed_total_paise));
        setManualTotalOverride(true);
        setEstimatedCostInr(paiseToRupeesInput(o.estimated_cost_paise));
        setSpecialInstructions(o.special_instructions || '');
        setInternalNotes(o.internal_notes || '');

        setYtLiveSessionName(o.yt_live_session_name || '');
        setYtLiveSessionDate(o.yt_live_session_date || o.order_date);
        setYtLiveOrderRef(o.yt_live_order_ref || '');
        setYtProductVariant(o.yt_product_variant || '');
        setYtCustomerConfirmed(Boolean(o.yt_customer_confirmed));
        setYtDispatchDetails(o.yt_dispatch_details || '');

        setEventName(o.event_name || '');
        setEventDate(o.event_date || o.due_date);
        setEventVenue(o.event_venue || '');
        setEventType(o.event_type || '');
        setSetupRequirements(o.setup_requirements || '');
        setSoundRequirements(o.sound_requirements || '');
        setLightingRequirements(o.lighting_requirements || '');
        setStageDecorRequirements(o.stage_decor_requirements || '');
        setCrewRequirements(o.crew_requirements || '');
        setEquipmentRequirements(o.equipment_requirements || '');

        if (res.items?.length) {
          setItems(
            res.items.map((it: any) => ({
              itemName: it.item_name,
              description: it.description || '',
              variant: it.variant || '',
              quantity: String(it.quantity),
              unit: it.unit,
              unitPriceInr: paiseToRupeesInput(it.unit_price_paise),
            }))
          );
        }
      })
      .catch(err => showToast(err.message || 'Failed to load order', 'error'))
      .finally(() => setLoading(false));
  }, [id, showToast]);

  // Auto-calculate agreed total from items unless manually overridden
  const itemsTotalPaise = items.reduce((sum, it) => {
    const qty = Number(it.quantity) || 0;
    const price = rupeesInputToPaise(it.unitPriceInr);
    return sum + Math.round(qty * price);
  }, 0);

  useEffect(() => {
    if (!manualTotalOverride && itemsTotalPaise > 0) {
      setAgreedTotalInr(paiseToRupeesInput(itemsTotalPaise));
    }
  }, [itemsTotalPaise, manualTotalOverride]);

  const handleOrderTypeSelect = (type: string) => {
    setOrderType(type);
    if (!isEdit) {
      if (type === 'YOUTUBE_LIVE') setOrderSource('YOUTUBE_LIVE');
      else if (type === 'EVENT_PRODUCTION' && orderSource === 'YOUTUBE_LIVE') setOrderSource('WHATSAPP');
      else if (orderSource === 'YOUTUBE_LIVE') setOrderSource('DIRECT');
    }
  };

  const handleQuickCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCust(true);
    try {
      const res = await api.post('/api/customers', {
        fullName: newCustName,
        primaryMobile: newCustMobile,
        city: newCustCity || undefined,
      });
      setCustomers(prev => [res.customer, ...prev]);
      setCustomerId(res.customer.id);
      setCustModalOpen(false);
      setNewCustName('');
      setNewCustMobile('');
      setNewCustCity('');
      showToast(`Customer ${res.customer.full_name} added`, 'success');
    } catch (err: any) {
      showToast(err.message || 'Failed to add customer', 'error');
    } finally {
      setSavingCust(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerId) {
      showToast('Please select or create a customer', 'warning');
      return;
    }
    if (!title.trim()) {
      showToast('Order title / product / service name is required', 'warning');
      return;
    }

    const validItems = items
      .filter(it => it.itemName.trim())
      .map(it => ({
        itemName: it.itemName.trim(),
        description: it.description.trim() || null,
        variant: it.variant.trim() || null,
        quantity: Number(it.quantity) > 0 ? Number(it.quantity) : 1,
        unit: it.unit || 'pcs',
        unitPricePaise: rupeesInputToPaise(it.unitPriceInr),
      }));

    const agreedTotalPaise = rupeesInputToPaise(agreedTotalInr);

    const payload: any = {
      customerId,
      orderType,
      orderCategory: orderCategory || null,
      orderSource,
      orderDate,
      dueDate,
      priority,
      status,
      title: title.trim(),
      description: description.trim() || null,
      agreedTotalPaise,
      estimatedCostPaise: rupeesInputToPaise(estimatedCostInr),
      specialInstructions: specialInstructions.trim() || null,
      internalNotes: internalNotes.trim() || null,
      items: validItems,
    };

    if (!isEdit && rupeesInputToPaise(advanceReceivedInr) > 0) {
      payload.advanceReceivedPaise = rupeesInputToPaise(advanceReceivedInr);
      payload.advancePaymentMethod = advancePaymentMethod;
      payload.advancePaymentRef = advancePaymentRef.trim() || undefined;
    }

    if (orderType === 'YOUTUBE_LIVE') {
      payload.ytLiveSessionName = ytLiveSessionName.trim() || null;
      payload.ytLiveSessionDate = ytLiveSessionDate || null;
      payload.ytLiveOrderRef = ytLiveOrderRef.trim() || null;
      payload.ytProductVariant = ytProductVariant.trim() || null;
      payload.ytCustomerConfirmed = ytCustomerConfirmed;
      payload.ytDispatchDetails = ytDispatchDetails.trim() || null;
    }

    if (orderType === 'EVENT_PRODUCTION') {
      payload.eventName = eventName.trim() || null;
      payload.eventDate = eventDate || null;
      payload.eventVenue = eventVenue.trim() || null;
      payload.eventType = eventType.trim() || null;
      payload.setupRequirements = setupRequirements.trim() || null;
      payload.soundRequirements = soundRequirements.trim() || null;
      payload.lightingRequirements = lightingRequirements.trim() || null;
      payload.stageDecorRequirements = stageDecorRequirements.trim() || null;
      payload.crewRequirements = crewRequirements.trim() || null;
      payload.equipmentRequirements = equipmentRequirements.trim() || null;
    }

    setSubmitting(true);
    try {
      if (isEdit) {
        await api.put(`/api/orders/${id}`, payload);
        showToast('Order updated successfully', 'success');
        navigate(`/orders/${id}`);
      } else {
        const res = await api.post('/api/orders', payload);
        showToast(`Created order ${res.order.order_code}`, 'success');
        navigate(`/orders/${res.order.id}`);
      }
    } catch (err: any) {
      showToast(err.message || 'Failed to save order', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return <LoadingState />;

  const filteredCustomers = customers.filter(c =>
    !customerSearch.trim()
      ? true
      : c.full_name.toLowerCase().includes(customerSearch.toLowerCase()) ||
        c.primary_mobile.includes(customerSearch) ||
        c.customer_code.toLowerCase().includes(customerSearch.toLowerCase())
  );

  const unitsList: string[] = settings?.units || ['pcs', 'set', 'box', 'day', 'event', 'service'];
  const categoriesList: string[] = settings?.orderCategories || [];
  const paymentMethods: string[] = settings?.paymentMethods || ['Cash', 'UPI', 'Bank Transfer', 'Card'];

  return (
    <div className="space-y-4 max-w-5xl mx-auto">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={() => navigate(-1)}>
          <ArrowLeft className="w-4 h-4" /> Back
        </Button>
      </div>

      <PageHeader
        title={isEdit ? 'Edit Order' : 'Create New Order'}
        subtitle="Select the order workflow type — only relevant fields appear for each order type"
      />

      <form onSubmit={handleSubmit} className="space-y-5">
        {/* Step 1: Order Type Selector */}
        <Card className="p-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#A3A3A3] mb-3">1. Order Type</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
            {ORDER_TYPES.map(t => {
              const Icon = t.icon;
              const active = orderType === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => handleOrderTypeSelect(t.key)}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    active
                      ? 'bg-[#F4A261]/15 border-[#F4A261] text-white'
                      : 'bg-[#171717] border-[#383838] text-[#A3A3A3] hover:text-white'
                  }`}
                >
                  <Icon className={`w-4 h-4 mb-1.5 ${active ? 'text-[#F4A261]' : 'text-[#A3A3A3]'}`} />
                  <div className="text-xs font-semibold text-white">{t.label}</div>
                  <div className="text-[11px] text-[#A3A3A3] mt-0.5 leading-tight">{t.desc}</div>
                </button>
              );
            })}
          </div>
        </Card>

        {/* Step 2: Customer & Core Metadata */}
        <Card className="p-4 space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]">2. Customer & Basic Details</span>
            <Button type="button" size="sm" variant="secondary" onClick={() => setCustModalOpen(true)}>
              <UserPlus className="w-3.5 h-3.5" /> Quick New Customer
            </Button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Input
              label="Filter Customers"
              placeholder="Search name or mobile..."
              value={customerSearch}
              onChange={e => setCustomerSearch(e.target.value)}
            />
            <Select label="Customer *" value={customerId} onChange={e => setCustomerId(e.target.value)} required>
              <option value="">-- Select Customer --</option>
              {filteredCustomers.map(c => (
                <option key={c.id} value={c.id}>
                  {c.full_name} ({c.primary_mobile}) — {c.customer_code}
                </option>
              ))}
            </Select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <Select label="Order Source *" value={orderSource} onChange={e => setOrderSource(e.target.value)}>
              {Object.entries(ORDER_SOURCE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </Select>
            <Select label="Category" value={orderCategory} onChange={e => setOrderCategory(e.target.value)}>
              <option value="">Select Category</option>
              {categoriesList.map(c => (
                <option key={c} value={c}>{c}</option>
              ))}
            </Select>
            <Input label="Order Date *" type="date" value={orderDate} onChange={e => setOrderDate(e.target.value)} required />
            <Input label="Required Delivery / Due Date *" type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} required />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-1">
              <Select label="Priority" value={priority} onChange={e => setPriority(e.target.value)}>
                {Object.entries(PRIORITY_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </Select>
            </div>
            <div className="sm:col-span-1">
              <Select label="Status" value={status} onChange={e => setStatus(e.target.value)}>
                {ORDER_STATUS_FLOW.map(s => (
                  <option key={s} value={s}>{ORDER_STATUS_LABELS[s]}</option>
                ))}
              </Select>
            </div>
            <div className="sm:col-span-1">
              <Input
                label="Order Title / Product / Service *"
                placeholder="e.g. RGB Studio Tube Pair or Mehta Sangeet"
                value={title}
                onChange={e => setTitle(e.target.value)}
                required
              />
            </div>
          </div>

          <Textarea
            label="Order Description"
            rows={2}
            placeholder="Scope, dimensions, color/finish, or summary..."
            value={description}
            onChange={e => setDescription(e.target.value)}
          />
        </Card>

        {/* Conditional Section A: YouTube Live Specific Fields */}
        {orderType === 'YOUTUBE_LIVE' && (
          <Card className="p-4 space-y-3 border-[#EF4444]/35">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#F4A261]">
              <Youtube className="w-4 h-4 text-[#EF4444]" />
              YouTube Live Order Details
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <Input
                label="Live Session Name"
                placeholder="e.g. Friday Creator Gear Live #45"
                value={ytLiveSessionName}
                onChange={e => setYtLiveSessionName(e.target.value)}
              />
              <Input
                label="Live Session Date"
                type="date"
                value={ytLiveSessionDate}
                onChange={e => setYtLiveSessionDate(e.target.value)}
              />
              <Input
                label="Live Order / Comment Reference"
                placeholder="e.g. YT-CMT-1042"
                value={ytLiveOrderRef}
                onChange={e => setYtLiveOrderRef(e.target.value)}
              />
              <Input
                label="Product Variant"
                placeholder="e.g. Warm Gold / 4ft Pro"
                value={ytProductVariant}
                onChange={e => setYtProductVariant(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
              <Input
                label="Dispatch / Shipping Details"
                placeholder="Courier, tracking note, pickup or local delivery address"
                value={ytDispatchDetails}
                onChange={e => setYtDispatchDetails(e.target.value)}
              />
              <label className="flex items-center gap-2.5 p-2.5 rounded-lg bg-[#171717] border border-[#383838] cursor-pointer mt-4">
                <input
                  type="checkbox"
                  checked={ytCustomerConfirmed}
                  onChange={e => setYtCustomerConfirmed(e.target.checked)}
                  className="accent-[#22C55E]"
                />
                <span className="text-xs text-white font-medium">Customer WhatsApp / Phone Confirmed</span>
              </label>
            </div>
          </Card>
        )}

        {/* Conditional Section B: Event / Production Booking Specific Fields */}
        {orderType === 'EVENT_PRODUCTION' && (
          <Card className="p-4 space-y-3 border-[#F4A261]/35">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#F4A261]">
              <Sparkles className="w-4 h-4" />
              Event & Production Specifications
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <Input label="Event Name" placeholder="e.g. Kapoor Wedding Sangeet" value={eventName} onChange={e => setEventName(e.target.value)} />
              <Input label="Event Date" type="date" value={eventDate} onChange={e => setEventDate(e.target.value)} />
              <Input label="Event Type" placeholder="Sangeet / Corporate / Concert" value={eventType} onChange={e => setEventType(e.target.value)} />
              <Input label="Venue / Location" placeholder="Full venue address" value={eventVenue} onChange={e => setEventVenue(e.target.value)} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <Textarea label="Setup Requirements" rows={2} value={setupRequirements} onChange={e => setSetupRequirements(e.target.value)} />
              <Textarea label="Sound Requirements" rows={2} value={soundRequirements} onChange={e => setSoundRequirements(e.target.value)} />
              <Textarea label="Lighting Requirements" rows={2} value={lightingRequirements} onChange={e => setLightingRequirements(e.target.value)} />
              <Textarea label="Stage & Decor Requirements" rows={2} value={stageDecorRequirements} onChange={e => setStageDecorRequirements(e.target.value)} />
              <Textarea label="Crew Requirements" rows={2} value={crewRequirements} onChange={e => setCrewRequirements(e.target.value)} />
              <Textarea label="Equipment Requirements" rows={2} value={equipmentRequirements} onChange={e => setEquipmentRequirements(e.target.value)} />
            </div>
          </Card>
        )}

        {/* Step 3: Items / Services & Pricing */}
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]">3. Items / Services & Financials</span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() =>
                setItems(prev => [
                  ...prev,
                  { itemName: '', description: '', variant: '', quantity: '1', unit: 'pcs', unitPriceInr: '' },
                ])
              }
            >
              <Plus className="w-3.5 h-3.5" /> Add Line Item
            </Button>
          </div>

          <div className="space-y-2">
            {items.map((it, idx) => {
              const lineTotal = Math.round((Number(it.quantity) || 0) * rupeesInputToPaise(it.unitPriceInr));
              return (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 p-2.5 rounded-lg bg-[#171717] border border-[#383838] items-end">
                  <div className="sm:col-span-4">
                    <Input
                      label={idx === 0 ? 'Item / Service Name' : undefined}
                      placeholder="Item or service name"
                      value={it.itemName}
                      onChange={e => {
                        const val = e.target.value;
                        setItems(prev => prev.map((x, i) => (i === idx ? { ...x, itemName: val } : x)));
                      }}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <Input
                      label={idx === 0 ? 'Qty' : undefined}
                      type="number"
                      step="any"
                      min="0.01"
                      value={it.quantity}
                      onChange={e => {
                        const val = e.target.value;
                        setItems(prev => prev.map((x, i) => (i === idx ? { ...x, quantity: val } : x)));
                      }}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <Select
                      label={idx === 0 ? 'Unit' : undefined}
                      value={it.unit}
                      onChange={e => {
                        const val = e.target.value;
                        setItems(prev => prev.map((x, i) => (i === idx ? { ...x, unit: val } : x)));
                      }}
                    >
                      {unitsList.map(u => (
                        <option key={u} value={u}>{u}</option>
                      ))}
                    </Select>
                  </div>
                  <div className="sm:col-span-2">
                    <Input
                      label={idx === 0 ? 'Unit Price (₹)' : undefined}
                      type="number"
                      step="any"
                      min="0"
                      placeholder="0"
                      value={it.unitPriceInr}
                      onChange={e => {
                        const val = e.target.value;
                        setManualTotalOverride(false);
                        setItems(prev => prev.map((x, i) => (i === idx ? { ...x, unitPriceInr: val } : x)));
                      }}
                    />
                  </div>
                  <div className="sm:col-span-2 flex items-center justify-between gap-2 pb-1">
                    <span className="text-xs font-semibold tabular-nums text-[#F4A261]">{formatINR(lineTotal)}</span>
                    {items.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setItems(prev => prev.filter((_, i) => i !== idx))}
                        className="p-1.5 text-[#A3A3A3] hover:text-[#EF4444]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-[#383838]">
            <Input
              label="Agreed Total Amount (₹) *"
              type="number"
              step="any"
              min="0"
              value={agreedTotalInr}
              onChange={e => {
                setManualTotalOverride(true);
                setAgreedTotalInr(e.target.value);
              }}
              required
            />
            <Input
              label="Estimated Cost Budget (₹)"
              type="number"
              step="any"
              min="0"
              placeholder="Optional estimate"
              value={estimatedCostInr}
              onChange={e => setEstimatedCostInr(e.target.value)}
            />
            {!isEdit && (
              <>
                <Input
                  label="Advance Received Now (₹)"
                  type="number"
                  step="any"
                  min="0"
                  placeholder="Optional (0 allowed)"
                  value={advanceReceivedInr}
                  onChange={e => setAdvanceReceivedInr(e.target.value)}
                />
                <Select
                  label="Advance Method"
                  value={advancePaymentMethod}
                  onChange={e => setAdvancePaymentMethod(e.target.value)}
                >
                  {paymentMethods.map(m => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </Select>
              </>
            )}
          </div>

          {!isEdit && rupeesInputToPaise(advanceReceivedInr) > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-[#171717] border border-[#383838] rounded-lg p-3">
              <Input
                label="Advance Transaction Reference"
                placeholder="UPI ID / Ref no."
                value={advancePaymentRef}
                onChange={e => setAdvancePaymentRef(e.target.value)}
              />
              <div className="flex items-center justify-between pt-4">
                <span className="text-[#A3A3A3]">Remaining Balance After Advance:</span>
                <span className="text-sm font-semibold text-[#F59E0B] tabular-nums">
                  {formatINR(Math.max(0, rupeesInputToPaise(agreedTotalInr) - rupeesInputToPaise(advanceReceivedInr)))}
                </span>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Textarea
              label="Special Instructions (Client-facing)"
              rows={2}
              value={specialInstructions}
              onChange={e => setSpecialInstructions(e.target.value)}
            />
            <Textarea
              label="Internal Notes (Admin only)"
              rows={2}
              value={internalNotes}
              onChange={e => setInternalNotes(e.target.value)}
            />
          </div>
        </Card>

        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => navigate(-1)}>
            Cancel
          </Button>
          <Button type="submit" loading={submitting} size="lg">
            {isEdit ? 'Save Order Changes' : 'Create Order'}
          </Button>
        </div>
      </form>

      {/* Inline Quick Customer Modal */}
      <Modal open={custModalOpen} onClose={() => setCustModalOpen(false)} title="Quick Add Customer">
        <form onSubmit={handleQuickCreateCustomer} className="space-y-3">
          <Input label="Full Name *" value={newCustName} onChange={e => setNewCustName(e.target.value)} required />
          <Input label="Primary Mobile *" value={newCustMobile} onChange={e => setNewCustMobile(e.target.value)} required />
          <Input label="City" value={newCustCity} onChange={e => setNewCustCity(e.target.value)} />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setCustModalOpen(false)}>Cancel</Button>
            <Button type="submit" loading={savingCust}>Save Customer</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
