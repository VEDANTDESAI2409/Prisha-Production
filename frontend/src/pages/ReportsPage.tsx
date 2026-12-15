import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Download, FileSpreadsheet, FileText, Printer } from 'lucide-react';
import { api, downloadFile } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { Button, Card, Input, LoadingState, PageHeader, StatCard } from '../components/ui/Primitives';

const REPORT_TYPES = [
  { key: 'all-orders', label: 'All Orders Report' },
  { key: 'new-orders', label: 'New Orders Report' },
  { key: 'confirmed-orders', label: 'Confirmed Orders Report' },
  { key: 'in-progress-orders', label: 'In Progress Orders Report' },
  { key: 'completed-orders', label: 'Completed Orders Report' },
  { key: 'delivered-orders', label: 'Delivered Orders Report' },
  { key: 'cancelled-orders', label: 'Cancelled Orders Report' },
  { key: 'overdue-orders', label: 'Overdue Orders Report' },
  { key: 'monthly-order-summary', label: 'Monthly Order Summary' },
  { key: 'customer-report', label: 'Customer Report' },
  { key: 'karigar-report', label: 'Karigar Report' },
  { key: 'attendance-report', label: 'Attendance Report' },
  { key: 'salary-report', label: 'Salary Report' },
  { key: 'expense-report', label: 'Expense Report' },
  { key: 'material-usage-report', label: 'Material Usage Report' },
  { key: 'equipment-movement-report', label: 'Equipment Movement Report' },
  { key: 'customer-payment-report', label: 'Customer Payment Report' },
  { key: 'pending-payment-report', label: 'Pending Payment Report' },
  { key: 'order-profit-loss', label: 'Order-wise Profit & Loss' },
  { key: 'monthly-business-profit-loss', label: 'Monthly Business Profit & Loss' },
];

const VALID_REPORT_KEYS = new Set(REPORT_TYPES.map(r => r.key));
const DEFAULT_REPORT_KEY = 'order-profit-loss';

export function ReportsPage() {
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedReport = searchParams.get('report');
  const [reportKey, setReportKey] = useState(
    requestedReport && VALID_REPORT_KEYS.has(requestedReport) ? requestedReport : DEFAULT_REPORT_KEY
  );
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [search, setSearch] = useState('');
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const param = searchParams.get('report');
    if (param && VALID_REPORT_KEYS.has(param) && param !== reportKey) {
      setReportKey(param);
    }
  }, [searchParams]);

  const load = async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams();
      if (startDate && endDate) {
        q.set('preset', 'custom');
        q.set('startDate', startDate);
        q.set('endDate', endDate);
      } else {
        q.set('preset', 'all');
      }
      if (search) q.set('search', search);
      const res = await api.get(`/api/reports/${reportKey}?${q}`);
      setData(res);
    } catch (err: any) {
      showToast(err.message || 'Failed to generate report', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [reportKey]);

  const [exportingFormat, setExportingFormat] = useState<'xlsx' | 'csv' | 'pdf' | null>(null);

  const exportUrl = (fmt: 'xlsx' | 'csv' | 'pdf') => {
    const q = new URLSearchParams({ format: fmt });
    if (startDate && endDate) {
      q.set('preset', 'custom');
      q.set('startDate', startDate);
      q.set('endDate', endDate);
    } else {
      q.set('preset', 'all');
    }
    if (search) q.set('search', search);
    return `/api/reports/${reportKey}/export?${q}`;
  };

  const handleExport = async (fmt: 'xlsx' | 'csv' | 'pdf') => {
    setExportingFormat(fmt);
    try {
      await downloadFile(exportUrl(fmt), `prisha-${reportKey}.${fmt}`);
    } catch (err: any) {
      showToast(err.message || `Failed to export ${fmt.toUpperCase()} report`, 'error');
    } finally {
      setExportingFormat(null);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Reports & Exports"
        subtitle="All 20 operational, inventory, attendance, payroll & P&L reports with Excel, CSV, PDF & Print support"
        actions={
          <div className="flex flex-wrap gap-2 no-print">
            <Button size="sm" variant="secondary" loading={exportingFormat === 'xlsx'} onClick={() => handleExport('xlsx')}>
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#22C55E]" /> Excel
            </Button>
            <Button size="sm" variant="secondary" loading={exportingFormat === 'csv'} onClick={() => handleExport('csv')}>
              <Download className="w-3.5 h-3.5 text-[#F4A261]" /> CSV
            </Button>
            <Button size="sm" variant="secondary" loading={exportingFormat === 'pdf'} onClick={() => handleExport('pdf')}>
              <FileText className="w-3.5 h-3.5 text-[#EF4444]" /> PDF
            </Button>
            <Button size="sm" variant="secondary" onClick={() => window.print()}>
              <Printer className="w-3.5 h-3.5" /> Print
            </Button>
          </div>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-4 items-start">
        <Card className="p-2 space-y-0.5 max-h-[600px] overflow-y-auto no-print">
          <div className="px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#A3A3A3]">
            20 Business Reports
          </div>
          {REPORT_TYPES.map(rt => (
            <button
              key={rt.key}
              onClick={() => {
                setReportKey(rt.key);
                const next = new URLSearchParams(searchParams);
                next.set('report', rt.key);
                setSearchParams(next, { replace: true });
              }}
              className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                reportKey === rt.key
                  ? 'bg-[#F4A261]/15 text-[#F4A261] font-semibold border border-[#F4A261]/30'
                  : 'text-[#A3A3A3] hover:text-white hover:bg-[#2D2D2D]'
              }`}
            >
              {rt.label}
            </button>
          ))}
        </Card>

        <div className="space-y-4">
          <Card className="p-3 flex flex-wrap items-end gap-3 no-print">
            <Input label="From Date" type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="w-40 text-xs" />
            <Input label="To Date" type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="w-40 text-xs" />
            <Input label="Search Filter" value={search} onChange={e => setSearch(e.target.value)} placeholder="Order, customer, category..." className="flex-1 min-w-[160px] text-xs" />
            <Button size="sm" onClick={load}>Apply Filters</Button>
          </Card>

          {loading ? (
            <LoadingState />
          ) : data ? (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {Object.entries(data.summary || {}).slice(0, 4).map(([k, v]: [string, any]) => (
                  <StatCard key={k} label={k} value={String(v)} />
                ))}
              </div>

              <Card className="overflow-hidden">
                <div className="px-4 py-3 border-b border-[#383838] flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">{data.title}</h3>
                  <span className="text-xs text-[#A3A3A3]">{data.rows?.length || 0} record(s)</span>
                </div>
                {data.rows?.length === 0 ? (
                  <div className="p-8 text-center text-xs text-[#737373]">No matching records for the selected filters.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-[#383838] bg-[#1F1F1F] text-[#A3A3A3]">
                          {data.columns.map((c: any) => (
                            <th key={c.key} className={`py-2 px-3 whitespace-nowrap ${c.align === 'right' ? 'text-right' : ''}`}>
                              {c.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#383838]">
                        {data.rows.map((row: any, idx: number) => (
                          <tr key={idx} className="hover:bg-[#2D2D2D]/40">
                            {data.columns.map((c: any) => (
                              <td
                                key={c.key}
                                className={`py-2 px-3 text-white whitespace-nowrap ${c.align === 'right' ? 'text-right tabular-nums' : ''}`}
                              >
                                {row[c.key] ?? '—'}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
