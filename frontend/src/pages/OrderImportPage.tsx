import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Download, Upload, CheckCircle2, AlertTriangle, XCircle } from 'lucide-react';
import { api, downloadFile } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { todayIST } from '../lib/format';
import { Badge, Button, Card, PageHeader, Select } from '../components/ui/Primitives';

const APP_FIELDS = [
  { key: 'customerName', label: 'Customer Name *' },
  { key: 'mobile', label: 'Mobile Number *' },
  { key: 'orderType', label: 'Order Type (YOUTUBE_LIVE/PRODUCT/SERVICE/EVENT_PRODUCTION/CUSTOM)' },
  { key: 'orderSource', label: 'Order Source' },
  { key: 'title', label: 'Product / Service / Order Title *' },
  { key: 'orderDate', label: 'Order Date (YYYY-MM-DD) *' },
  { key: 'dueDate', label: 'Due Date (YYYY-MM-DD) *' },
  { key: 'totalAmountInr', label: 'Total Amount (INR) *' },
  { key: 'advanceInr', label: 'Advance Received (INR)' },
  { key: 'priority', label: 'Priority' },
  { key: 'ytLiveSessionName', label: 'YouTube Live Session Name' },
  { key: 'eventVenue', label: 'Event Venue' },
  { key: 'notes', label: 'Notes / Instructions' },
] as const;

export function OrderImportPage() {
  const navigate = useNavigate();
  const { showToast } = useToast();

  const [step, setStep] = useState<'upload' | 'map' | 'validate' | 'done'>('upload');
  const [parsing, setParsing] = useState(false);
  const [validating, setValidating] = useState(false);
  const [committing, setCommitting] = useState(false);

  const [headers, setHeaders] = useState<string[]>([]);
  const [rawRows, setRawRows] = useState<any[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [mappedRows, setMappedRows] = useState<any[]>([]);
  const [validationResults, setValidationResults] = useState<any[]>([]);
  const [excludedRowNums, setExcludedRowNums] = useState<Set<number>>(new Set());
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [importSummary, setImportSummary] = useState<any>(null);

  const autoDetectMapping = (cols: string[]) => {
    const m: Record<string, string> = {};
    const match = (patterns: string[]) =>
      cols.find(c => patterns.some(p => c.toLowerCase().includes(p))) || '';

    m.customerName = match(['customer', 'client', 'name']);
    m.mobile = match(['mobile', 'phone', 'contact']);
    m.orderType = match(['type', 'category']);
    m.orderSource = match(['source', 'channel']);
    m.title = match(['title', 'product', 'service', 'item']);
    m.orderDate = match(['order date', 'order_date', 'date']);
    m.dueDate = match(['due date', 'due_date', 'delivery']);
    m.totalAmountInr = match(['total', 'amount', 'price']);
    m.advanceInr = match(['advance', 'paid']);
    m.priority = match(['priority']);
    m.ytLiveSessionName = match(['session', 'live']);
    m.eventVenue = match(['venue', 'location']);
    m.notes = match(['note', 'instruction', 'remark']);
    return m;
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setParsing(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await api.post('/api/orders/import/parse', fd);
      setHeaders(res.headers || []);
      setRawRows(res.rows || []);
      setMapping(autoDetectMapping(res.headers || []));
      setStep('map');
      showToast(`Parsed ${res.rows?.length || 0} row(s) from ${file.name}`, 'success');
    } catch (err: any) {
      showToast(err.message || 'Failed to parse spreadsheet', 'error');
    } finally {
      setParsing(false);
    }
  };

  const runValidation = async (customRows?: any[]) => {
    const rowsToValidate =
      customRows ||
      rawRows.map((r, i) => ({
        rowNumber: Number(r.__rowNum || i + 2),
        customerName: r[mapping.customerName] || '',
        mobile: r[mapping.mobile] || '',
        orderType: r[mapping.orderType] || 'PRODUCT',
        orderSource: r[mapping.orderSource] || 'DIRECT',
        title: r[mapping.title] || '',
        orderDate: r[mapping.orderDate] || todayIST(),
        dueDate: r[mapping.dueDate] || todayIST(),
        totalAmountInr: r[mapping.totalAmountInr] || '',
        advanceInr: r[mapping.advanceInr] || '',
        priority: r[mapping.priority] || 'MEDIUM',
        ytLiveSessionName: r[mapping.ytLiveSessionName] || '',
        eventVenue: r[mapping.eventVenue] || '',
        notes: r[mapping.notes] || '',
      }));

    setMappedRows(rowsToValidate);
    setValidating(true);
    try {
      const res = await api.post('/api/orders/import/validate', { rows: rowsToValidate });
      setValidationResults(res.results || []);
      setStep('validate');
    } catch (err: any) {
      showToast(err.message || 'Validation failed', 'error');
    } finally {
      setValidating(false);
    }
  };

  const updateRowField = (rowNumber: number, field: string, value: string) => {
    const updated = mappedRows.map(r => (r.rowNumber === rowNumber ? { ...r, [field]: value } : r));
    setMappedRows(updated);
  };

  const toggleExclude = (rowNumber: number) => {
    setExcludedRowNums(prev => {
      const next = new Set(prev);
      if (next.has(rowNumber)) next.delete(rowNumber);
      else next.add(rowNumber);
      return next;
    });
  };

  const handleConfirmImport = async () => {
    const activeRows = mappedRows.filter(r => !excludedRowNums.has(r.rowNumber));
    if (activeRows.length === 0) {
      showToast('No rows selected for import', 'warning');
      return;
    }
    setCommitting(true);
    try {
      const res = await api.post('/api/orders/import/commit', {
        rows: activeRows,
        skipDuplicates,
      });
      setImportSummary(res);
      setStep('done');
      showToast(`Imported ${res.importedCount} order(s)`, res.importedCount > 0 ? 'success' : 'warning');
    } catch (err: any) {
      showToast(err.message || 'Import commit failed', 'error');
    } finally {
      setCommitting(false);
    }
  };

  const validCount = validationResults.filter(r => r.valid && !excludedRowNums.has(r.rowNumber)).length;
  const errorCount = validationResults.filter(r => !r.valid && !excludedRowNums.has(r.rowNumber)).length;

  return (
    <div className="space-y-4 max-w-6xl mx-auto">
      <div className="flex items-center justify-between">
        <Button variant="ghost" size="sm" onClick={() => navigate('/orders')}>
          <ArrowLeft className="w-4 h-4" /> Back to Orders
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={async () => {
            try {
              await downloadFile('/api/orders/import/template', 'prisha-orders-import-template.xlsx');
            } catch (err: any) {
              showToast(err.message || 'Failed to download template', 'error');
            }
          }}
        >
          <Download className="w-3.5 h-3.5 text-[#F4A261]" /> Download Sample .XLSX Template
        </Button>
      </div>

      <PageHeader
        title="Excel / CSV Order Import"
        subtitle="Upload spreadsheets, map columns, validate & fix row errors, detect duplicates, and import safely"
      />

      {/* Step 1: Upload */}
      {step === 'upload' && (
        <Card className="p-8 text-center space-y-4 border-dashed">
          <div className="w-12 h-12 rounded-xl bg-[#F4A261]/15 text-[#F4A261] flex items-center justify-center mx-auto">
            <Upload className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-white">Upload Orders File (.xlsx or .csv)</h3>
            <p className="text-xs text-[#A3A3A3] mt-1">
              Invalid rows are never silently imported. You can preview, edit, or exclude rows before confirmation.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#F4A261] hover:bg-[#e8914d] text-[#111111] font-semibold text-sm cursor-pointer">
            <Upload className="w-4 h-4" />
            {parsing ? 'Reading Spreadsheet...' : 'Choose Excel or CSV File'}
            <input type="file" accept=".xlsx,.csv" onChange={handleFileChange} className="hidden" disabled={parsing} />
          </label>
        </Card>
      )}

      {/* Step 2: Column Mapping + Preview */}
      {step === 'map' && (
        <div className="space-y-4">
          <Card className="p-4 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-white">Step 2: Map Columns ({rawRows.length} rows detected)</h3>
                <p className="text-xs text-[#A3A3A3]">Match your spreadsheet headers to Prisha Production order fields</p>
              </div>
              <Button onClick={() => runValidation()} loading={validating}>
                Validate Rows →
              </Button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {APP_FIELDS.map(f => (
                <Select
                  key={f.key}
                  label={f.label}
                  value={mapping[f.key] || ''}
                  onChange={e => setMapping(prev => ({ ...prev, [f.key]: e.target.value }))}
                >
                  <option value="">-- Not Mapped --</option>
                  {headers.map(h => (
                    <option key={h} value={h}>{h}</option>
                  ))}
                </Select>
              ))}
            </div>
          </Card>

          <Card className="p-4 space-y-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]">Raw File Preview (First 5 Rows)</h4>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#383838] text-[#A3A3A3]">
                    {headers.map(h => <th key={h} className="py-2 px-2">{h}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#383838]">
                  {rawRows.slice(0, 5).map((r, i) => (
                    <tr key={i}>
                      {headers.map(h => <td key={h} className="py-1.5 px-2 text-white whitespace-nowrap">{r[h]}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* Step 3: Row Validation, Inline Correction & Exclusion */}
      {step === 'validate' && (
        <Card className="p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="success">{validCount} Valid</Badge>
              {errorCount > 0 && <Badge tone="danger">{errorCount} With Errors</Badge>}
              <Badge tone="neutral">{excludedRowNums.size} Excluded</Badge>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 text-xs text-[#A3A3A3] cursor-pointer">
                <input
                  type="checkbox"
                  checked={skipDuplicates}
                  onChange={e => setSkipDuplicates(e.target.checked)}
                  className="accent-[#F4A261]"
                />
                Skip duplicate orders
              </label>
              <Button size="sm" variant="secondary" onClick={() => runValidation(mappedRows)} loading={validating}>
                Re-Validate Edits
              </Button>
              <Button size="sm" onClick={handleConfirmImport} loading={committing} disabled={validCount === 0}>
                Confirm Import ({validCount} valid)
              </Button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#383838] text-[#A3A3A3]">
                  <th className="py-2 px-2">Row</th>
                  <th className="py-2 px-2">Status</th>
                  <th className="py-2 px-2">Customer</th>
                  <th className="py-2 px-2">Mobile</th>
                  <th className="py-2 px-2">Title</th>
                  <th className="py-2 px-2">Type</th>
                  <th className="py-2 px-2">Due Date</th>
                  <th className="py-2 px-2">Total (₹)</th>
                  <th className="py-2 px-2">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#383838]">
                {mappedRows.map(r => {
                  const vr = validationResults.find(v => v.rowNumber === r.rowNumber);
                  const excluded = excludedRowNums.has(r.rowNumber);
                  return (
                    <tr key={r.rowNumber} className={excluded ? 'opacity-40' : ''}>
                      <td className="py-2 px-2 font-mono text-[#A3A3A3]">#{r.rowNumber}</td>
                      <td className="py-2 px-2">
                        {excluded ? (
                          <Badge>Excluded</Badge>
                        ) : vr?.valid ? (
                          vr.isDuplicate ? (
                            <Badge tone="warning">Duplicate ({vr.duplicateOrderCode})</Badge>
                          ) : (
                            <Badge tone="success">Ready</Badge>
                          )
                        ) : (
                          <div className="space-y-0.5">
                            <Badge tone="danger">Invalid</Badge>
                            <div className="text-[10px] text-[#EF4444] max-w-[180px]">{vr?.errors?.join('; ')}</div>
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-2">
                        <input
                          value={r.customerName}
                          onChange={e => updateRowField(r.rowNumber, 'customerName', e.target.value)}
                          className="bg-[#171717] border border-[#383838] rounded px-2 py-1 text-white w-32"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          value={r.mobile}
                          onChange={e => updateRowField(r.rowNumber, 'mobile', e.target.value)}
                          className="bg-[#171717] border border-[#383838] rounded px-2 py-1 text-white w-28"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          value={r.title}
                          onChange={e => updateRowField(r.rowNumber, 'title', e.target.value)}
                          className="bg-[#171717] border border-[#383838] rounded px-2 py-1 text-white w-40"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          value={r.orderType}
                          onChange={e => updateRowField(r.rowNumber, 'orderType', e.target.value)}
                          className="bg-[#171717] border border-[#383838] rounded px-2 py-1 text-white w-28"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          value={r.dueDate}
                          onChange={e => updateRowField(r.rowNumber, 'dueDate', e.target.value)}
                          className="bg-[#171717] border border-[#383838] rounded px-2 py-1 text-white w-28"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          value={r.totalAmountInr}
                          onChange={e => updateRowField(r.rowNumber, 'totalAmountInr', e.target.value)}
                          className="bg-[#171717] border border-[#383838] rounded px-2 py-1 text-white w-24"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <button
                          onClick={() => toggleExclude(r.rowNumber)}
                          className="text-xs text-[#F4A261] hover:underline"
                        >
                          {excluded ? 'Include' : 'Exclude'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Step 4: Results Summary */}
      {step === 'done' && importSummary && (
        <Card className="p-6 space-y-4">
          <div className="flex items-center gap-2.5 text-[#22C55E]">
            <CheckCircle2 className="w-6 h-6" />
            <h3 className="text-base font-semibold text-white">Import Complete</h3>
          </div>
          <div className="grid grid-cols-2 gap-4 max-w-md">
            <div className="p-3.5 rounded-lg bg-[#22C55E]/10 border border-[#22C55E]/30">
              <div className="text-xs text-[#A3A3A3]">Successfully Imported</div>
              <div className="text-2xl font-bold text-[#22C55E]">{importSummary.importedCount}</div>
            </div>
            <div className="p-3.5 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/30">
              <div className="text-xs text-[#A3A3A3]">Skipped / Failed</div>
              <div className="text-2xl font-bold text-[#EF4444]">{importSummary.failedCount}</div>
            </div>
          </div>

          {importSummary.failed?.length > 0 && (
            <div className="space-y-1 text-xs">
              <div className="font-semibold text-[#F59E0B] flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" /> Rejected / Skipped Rows:
              </div>
              {importSummary.failed.map((f: any, idx: number) => (
                <div key={idx} className="p-2 rounded bg-[#171717] border border-[#383838] text-[#A3A3A3] flex items-center gap-2">
                  <XCircle className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
                  Row #{f.rowNumber}: {f.reason}
                </div>
              ))}
            </div>
          )}

          <div className="flex gap-2">
            <Button onClick={() => navigate('/orders')}>Go to Orders</Button>
            <Button variant="secondary" onClick={() => setStep('upload')}>Import Another File</Button>
          </div>
        </Card>
      )}
    </div>
  );
}
