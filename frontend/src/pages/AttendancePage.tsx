import React, { useEffect, useState } from 'react';
import { CalendarCheck, CheckCircle2, Users } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { formatDate, formatPaise, todayIST } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  LoadingState,
  PageHeader,
  Select,
  StatCard,
} from '../components/ui/Primitives';

const STATUS_BADGE: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = {
  PRESENT: 'success',
  HALF_DAY: 'warning',
  ABSENT: 'danger',
  LEAVE: 'neutral',
};

export function AttendancePage() {
  const { showToast } = useToast();
  const [tab, setTab] = useState<'daily' | 'monthly' | 'records'>('daily');
  const [date, setDate] = useState(todayIST());
  const [month, setMonth] = useState(todayIST().slice(0, 7));

  const [karigars, setKarigars] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [records, setRecords] = useState<any[]>([]);
  const [monthlySummary, setMonthlySummary] = useState<any[]>([]);
  const [halfDayBps, setHalfDayBps] = useState(5000);
  const [allowUpdate, setAllowUpdate] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [bulkEntries, setBulkEntries] = useState<
    Record<string, { status: string; orderId: string; notes: string }>
  >({});

  const load = async () => {
    setLoading(true);
    try {
      const [karRes, ordRes, recRes, sumRes, setRes] = await Promise.all([
        api.get('/api/karigars?status=active'),
        api.get('/api/orders?limit=100'),
        api.get(`/api/attendance?date=${date}`),
        api.get(`/api/attendance/monthly-summary?month=${month}`),
        api.get('/api/settings'),
      ]);
      const kList = karRes.karigars || [];
      setKarigars(kList);
      setOrders(ordRes.orders || []);
      setRecords(recRes.attendance || []);
      setMonthlySummary(sumRes.summaries || []);
      if (setRes.settings?.halfDayMultiplierBps !== undefined) {
        setHalfDayBps(Number(setRes.settings.halfDayMultiplierBps));
      }

      const map: Record<string, { status: string; orderId: string; notes: string }> = {};
      for (const k of kList) {
        const existing = (recRes.attendance || []).find((r: any) => r.karigar_id === k.id);
        map[k.id] = {
          status: existing?.status || 'PRESENT',
          orderId: existing?.order_id || '',
          notes: existing?.notes || '',
        };
      }
      setBulkEntries(map);
    } catch (err: any) {
      showToast(err.message || 'Failed to load attendance', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [date, month]);

  const handleBulkSubmit = async () => {
    if (karigars.length === 0) return;
    setSaving(true);
    try {
      const payloadRecords = karigars.map(k => ({
        karigarId: k.id,
        status: bulkEntries[k.id]?.status || 'PRESENT',
        orderId: bulkEntries[k.id]?.orderId || null,
        notes: bulkEntries[k.id]?.notes || null,
      }));
      const res = await api.post('/api/attendance/bulk', {
        attendanceDate: date,
        allowUpdate,
        records: payloadRecords,
      });
      showToast(`Attendance saved (${res.insertedCount} new, ${res.updatedCount} updated)`, 'success');
      load();
    } catch (err: any) {
      showToast(err.message || 'Failed to save attendance', 'error');
    } finally {
      setSaving(false);
    }
  };

  const totalWagesForDate = records.reduce((s, r) => s + Number(r.earned_paise || 0), 0);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Karigar & Crew Attendance"
        subtitle={`Transparent wage calculation (Present = 100% daily rate, Half Day = ${Math.round(
          halfDayBps / 100
        )}% daily rate, Absent/Leave = ₹0)`}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 bg-[#111111] p-1 rounded-lg border border-[#383838] text-xs">
          {[
            ['daily', 'Mark Daily Attendance'],
            ['monthly', 'Monthly Summary'],
            ['records', 'Date Log'],
          ].map(([key, label]) => (
            <button
              key={key}
              onClick={() => setTab(key as any)}
              className={`px-3 py-1.5 rounded-md font-medium ${
                tab === key ? 'bg-[#F4A261] text-[#111111]' : 'text-[#A3A3A3] hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'monthly' ? (
          <Input type="month" value={month} onChange={e => setMonth(e.target.value)} className="w-44" />
        ) : (
          <Input type="date" value={date} onChange={e => setDate(e.target.value)} className="w-44" />
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <StatCard label="Active Crew" value={karigars.length} />
        <StatCard label="Marked on Date" value={records.length} />
        <StatCard label="Present / Half Day" value={records.filter(r => r.status === 'PRESENT' || r.status === 'HALF_DAY').length} tone="success" />
        <StatCard label="Wages Accrued (Selected Date)" value={formatPaise(totalWagesForDate)} tone="accent" />
      </div>

      {loading ? (
        <LoadingState />
      ) : tab === 'daily' ? (
        <Card className="p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-white">Attendance Sheet — {formatDate(date)}</h3>
              <label className="inline-flex items-center gap-1.5 text-xs text-[#A3A3A3] mt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowUpdate}
                  onChange={e => setAllowUpdate(e.target.checked)}
                  className="accent-[#F4A261]"
                />
                Allow updating existing entries for this date (uncheck to strictly reject duplicates)
              </label>
            </div>
            <Button onClick={handleBulkSubmit} loading={saving}>
              <CheckCircle2 className="w-4 h-4" /> Save All Attendance
            </Button>
          </div>

          {karigars.length === 0 ? (
            <EmptyState icon={Users} title="No active karigars" description="Add karigars first to mark attendance." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#383838] text-[#A3A3A3]">
                    <th className="py-2 px-2">Karigar / Crew</th>
                    <th className="py-2 px-2">Model / Daily Rate</th>
                    <th className="py-2 px-2">Status</th>
                    <th className="py-2 px-2">Linked Order (Optional)</th>
                    <th className="py-2 px-2">Notes</th>
                    <th className="py-2 px-2 text-right">Est. Wage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#383838]">
                  {karigars.map(k => {
                    const entry = bulkEntries[k.id] || { status: 'PRESENT', orderId: '', notes: '' };
                    const estWage =
                      k.payment_type === 'DAILY_WAGE'
                        ? entry.status === 'PRESENT'
                          ? Number(k.default_rate_paise || 0)
                          : entry.status === 'HALF_DAY'
                          ? Math.round((Number(k.default_rate_paise || 0) * halfDayBps) / 10000)
                          : 0
                        : 0;

                    return (
                      <tr key={k.id}>
                        <td className="py-2.5 px-2">
                          <div className="font-medium text-white">{k.full_name}</div>
                          <div className="text-[11px] text-[#737373]">{k.work_category || k.karigar_code}</div>
                        </td>
                        <td className="py-2.5 px-2 text-[#A3A3A3]">
                          {k.payment_type === 'DAILY_WAGE'
                            ? `${formatPaise(k.default_rate_paise)}/day`
                            : k.payment_type.replace(/_/g, ' ')}
                        </td>
                        <td className="py-2.5 px-2">
                          <Select
                            value={entry.status}
                            onChange={e =>
                              setBulkEntries(prev => ({
                                ...prev,
                                [k.id]: { ...entry, status: e.target.value },
                              }))
                            }
                            className="w-32 py-1 text-xs"
                          >
                            <option value="PRESENT">Present</option>
                            <option value="HALF_DAY">Half Day</option>
                            <option value="ABSENT">Absent</option>
                            <option value="LEAVE">Leave</option>
                          </Select>
                        </td>
                        <td className="py-2.5 px-2">
                          <Select
                            value={entry.orderId}
                            onChange={e =>
                              setBulkEntries(prev => ({
                                ...prev,
                                [k.id]: { ...entry, orderId: e.target.value },
                              }))
                            }
                            className="w-44 py-1 text-xs"
                          >
                            <option value="">General / No Order</option>
                            {orders.map(o => (
                              <option key={o.id} value={o.id}>{o.order_code} · {o.title}</option>
                            ))}
                          </Select>
                        </td>
                        <td className="py-2.5 px-2">
                          <input
                            value={entry.notes}
                            onChange={e =>
                              setBulkEntries(prev => ({
                                ...prev,
                                [k.id]: { ...entry, notes: e.target.value },
                              }))
                            }
                            placeholder="Optional note..."
                            className="bg-[#171717] border border-[#383838] rounded px-2 py-1 text-xs text-white w-36"
                          />
                        </td>
                        <td className="py-2.5 px-2 text-right font-semibold text-[#22C55E]">
                          {formatPaise(estWage)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : tab === 'monthly' ? (
        <Card className="p-4 space-y-3">
          <h3 className="text-sm font-semibold text-white">Monthly Attendance Summary ({month})</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#383838] text-[#A3A3A3]">
                  <th className="py-2 px-2">Karigar</th>
                  <th className="py-2 px-2">Pay Model</th>
                  <th className="py-2 px-2 text-right">Present</th>
                  <th className="py-2 px-2 text-right">Half Day</th>
                  <th className="py-2 px-2 text-right">Absent</th>
                  <th className="py-2 px-2 text-right">Leave</th>
                  <th className="py-2 px-2 text-right">Attendance Wages</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#383838]">
                {monthlySummary.map(row => (
                  <tr key={row.karigarId}>
                    <td className="py-2 px-2 text-white font-medium">
                      {row.fullName} <span className="text-[#737373]">({row.karigarCode})</span>
                    </td>
                    <td className="py-2 px-2 text-[#A3A3A3]">{row.paymentType}</td>
                    <td className="py-2 px-2 text-right text-[#22C55E]">{row.fullDays || 0}</td>
                    <td className="py-2 px-2 text-right text-[#F59E0B]">{row.halfDays || 0}</td>
                    <td className="py-2 px-2 text-right text-[#EF4444]">{row.absentDays || 0}</td>
                    <td className="py-2 px-2 text-right text-[#A3A3A3]">{row.leaveDays || 0}</td>
                    <td className="py-2 px-2 text-right font-semibold text-[#F4A261]">
                      {formatPaise(row.totalEarnedPaise)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : (
        <Card className="p-4 space-y-3">
          <h3 className="text-sm font-semibold text-white">Attendance Records ({formatDate(date)})</h3>
          {records.length === 0 ? (
            <EmptyState icon={CalendarCheck} title="No attendance logged for this date" description="Use Mark Daily Attendance to submit." />
          ) : (
            <div className="divide-y divide-[#383838] text-xs">
              {records.map(r => (
                <div key={r.id} className="py-2.5 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-white">
                      {r.karigar_name} · <Badge tone={STATUS_BADGE[r.status] || 'neutral'}>{r.status}</Badge>
                    </div>
                    <div className="text-[#A3A3A3]">{r.order_code || 'General'} {r.notes ? `· ${r.notes}` : ''}</div>
                  </div>
                  <div className="font-semibold text-[#22C55E]">{formatPaise(r.earned_paise)}</div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
