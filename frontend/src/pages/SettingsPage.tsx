import React, { useEffect, useState } from 'react';
import { Database, Download, KeyRound, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { api, downloadFile } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { formatDateTime, paiseToInputInr, rupeesInputToPaise } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  Input,
  LoadingState,
  PageHeader,
  Textarea,
} from '../components/ui/Primitives';

export function SettingsPage() {
  const { admin, refreshStatus } = useAuth();
  const { showToast } = useToast();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [settingsForm, setSettingsForm] = useState({
    businessName: 'Prisha Production',
    tagline: 'One Business. One Account. Every Device.',
    logoDataUrl: null as string | null,
    timezone: 'Asia/Kolkata',
    currencyCode: 'INR',
    defaultDailyWageInr: '700',
    halfDayMultiplierBps: '5000',
    orderCategoriesText: '',
    productCategoriesText: '',
    serviceCategoriesText: '',
    materialCategoriesText: '',
    expenseCategoriesText: '',
    paymentMethodsText: '',
    unitsText: '',
    notificationPrefs: {
      reminderTwoDaysBefore: true,
      reminderOnDeadlineDay: true,
      overdueOrderAlerts: true,
      lowStockAlerts: true,
      pendingSalaryAlerts: true,
      pendingCustomerPaymentAlerts: true,
      upcomingEventAlerts: true,
      pushEnabled: false,
    },
  });

  const [pwForm, setPwForm] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });

  const [rotPassword, setRotPassword] = useState('');
  const [newRecoveryKey, setNewRecoveryKey] = useState('');

  const [sessions, setSessions] = useState<any[]>([]);
  const [healthInfo, setHealthInfo] = useState<any>(null);
  const [demoStats, setDemoStats] = useState<any>(null);
  const [backupStatus, setBackupStatus] = useState<any>(null);
  const [backupFile, setBackupFile] = useState<File | null>(null);
  const [dryRunResult, setDryRunResult] = useState<any>(null);
  const [restoreConfirmText, setRestoreConfirmText] = useState('');
  const [busyAction, setBusyAction] = useState('');

  const loadAll = async () => {
    setLoading(true);
    try {
      const [setRes, meRes, demoRes, healthRes, backupStatusRes] = await Promise.all([
        api.get('/api/settings'),
        api.get('/api/auth/me'),
        api.get('/api/system/demo-status'),
        api.get('/api/system/health'),
        api.get('/api/system/backup/status').catch(() => null),
      ]);

      const s = setRes.settings;
      setSettingsForm({
        businessName: s.businessName || 'Prisha Production',
        tagline: s.tagline || '',
        logoDataUrl: s.logoDataUrl || null,
        timezone: s.timezone || 'Asia/Kolkata',
        currencyCode: s.currencyCode || 'INR',
        defaultDailyWageInr: paiseToInputInr(s.defaultDailyWagePaise ?? 70000),
        halfDayMultiplierBps: String(s.halfDayMultiplierBps ?? 5000),
        orderCategoriesText: (s.orderCategories || []).join(', '),
        productCategoriesText: (s.productCategories || []).join(', '),
        serviceCategoriesText: (s.serviceCategories || []).join(', '),
        materialCategoriesText: (s.materialCategories || []).join(', '),
        expenseCategoriesText: (s.expenseCategories || []).join(', '),
        paymentMethodsText: (s.paymentMethods || []).join(', '),
        unitsText: (s.units || []).join(', '),
        notificationPrefs: s.notificationPrefs || settingsForm.notificationPrefs,
      });

      setSessions(meRes.sessions || []);
      setDemoStats(demoRes);
      setHealthInfo(healthRes);
      setBackupStatus(backupStatusRes);
    } catch (err: any) {
      showToast(err.message || 'Failed to load settings', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const saveBusinessSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const splitList = (txt: string) =>
        txt
          .split(',')
          .map(x => x.trim())
          .filter(Boolean);

      await api.put('/api/settings', {
        businessName: settingsForm.businessName,
        tagline: settingsForm.tagline,
        logoDataUrl: settingsForm.logoDataUrl,
        timezone: settingsForm.timezone,
        currencyCode: settingsForm.currencyCode,
        defaultDailyWagePaise: rupeesInputToPaise(settingsForm.defaultDailyWageInr),
        halfDayMultiplierBps: Number(settingsForm.halfDayMultiplierBps || 5000),
        orderCategories: splitList(settingsForm.orderCategoriesText),
        productCategories: splitList(settingsForm.productCategoriesText),
        serviceCategories: splitList(settingsForm.serviceCategoriesText),
        materialCategories: splitList(settingsForm.materialCategoriesText),
        expenseCategories: splitList(settingsForm.expenseCategoriesText),
        paymentMethods: splitList(settingsForm.paymentMethodsText),
        units: splitList(settingsForm.unitsText),
        notificationPrefs: settingsForm.notificationPrefs,
      });
      await refreshStatus();
      showToast('Business settings saved', 'success');
    } catch (err: any) {
      showToast(err.message || 'Failed to save settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pwForm.newPassword !== pwForm.confirmPassword) {
      showToast('New passwords do not match', 'error');
      return;
    }
    setBusyAction('pw');
    try {
      await api.post('/api/auth/change-password', {
        currentPassword: pwForm.currentPassword,
        newPassword: pwForm.newPassword,
      });
      showToast('Password updated', 'success');
      setPwForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      loadAll();
    } catch (err: any) {
      showToast(err.message || 'Password change failed', 'error');
    } finally {
      setBusyAction('');
    }
  };

  const handleRotateRecoveryKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('rot');
    try {
      const res = await api.post('/api/auth/regenerate-recovery-key', { currentPassword: rotPassword });
      setNewRecoveryKey(res.recoveryKey);
      setRotPassword('');
      showToast('Master Recovery Key rotated', 'success');
    } catch (err: any) {
      showToast(err.message || 'Failed to regenerate key', 'error');
    } finally {
      setBusyAction('');
    }
  };

  const handleLogoSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 1_000_000) {
      showToast('Logo image must be under 1 MB', 'warning');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setSettingsForm(prev => ({ ...prev, logoDataUrl: String(reader.result || '') }));
      showToast('Logo selected — click Save All Settings to apply', 'info');
    };
    reader.readAsDataURL(file);
  };

  const handleSeedDemo = async () => {
    setBusyAction('seed');
    try {
      await api.post('/api/system/seed-demo');
      showToast('Sample demo records loaded (marked with DEMO badge)', 'success');
      loadAll();
    } catch (err: any) {
      showToast(err.message || 'Failed to load demo data', 'error');
    } finally {
      setBusyAction('');
    }
  };

  const handleClearDemo = async () => {
    if (!window.confirm('Remove all [DEMO] records? Your real business records will remain completely untouched.')) return;
    setBusyAction('clear');
    try {
      await api.post('/api/system/clear-demo');
      showToast('All demo records removed cleanly', 'info');
      loadAll();
    } catch (err: any) {
      showToast(err.message || 'Failed to clear demo data', 'error');
    } finally {
      setBusyAction('');
    }
  };

  const revokeSession = async (id: string) => {
    await api.post(`/api/auth/sessions/${id}/revoke`);
    showToast('Session revoked', 'info');
    loadAll();
  };

  const handleDownloadBackup = async () => {
    setBusyAction('backup-download');
    try {
      await downloadFile('/api/system/backup/json', 'prisha-backup.json');
      showToast('Backup downloaded securely', 'success');
    } catch (err: any) {
      showToast(err.message || 'Failed to download backup', 'error');
    } finally {
      setBusyAction('');
    }
  };

  const maxBackupUploadBytes = backupStatus?.limits?.maxBackupUploadBytes || 50 * 1024 * 1024;

  const handleDryRunRestore = async () => {
    if (!backupFile) {
      showToast('Select a .json backup file first', 'warning');
      return;
    }
    if (backupFile.size > maxBackupUploadBytes) {
      showToast(`Backup file exceeds the ${Math.round(maxBackupUploadBytes / (1024 * 1024))} MB upload limit.`, 'error');
      return;
    }
    setBusyAction('dry-run');
    setDryRunResult(null);
    setRestoreConfirmText('');
    try {
      const fd = new FormData();
      fd.append('backupFile', backupFile);
      fd.append('dryRun', 'true');
      const res = await api.post('/api/system/backup/restore', fd);
      setDryRunResult(res);
      if (res.validation?.valid) {
        showToast('Backup validated cleanly (dry-run passed)', 'success');
      } else {
        showToast('Backup validation reported errors', 'error');
      }
    } catch (err: any) {
      showToast(err.message || 'Backup validation failed', 'error');
    } finally {
      setBusyAction('');
    }
  };

  const handleExecuteRestore = async () => {
    if (!backupFile) return;
    if (backupFile.size > maxBackupUploadBytes) {
      showToast(`Backup file exceeds the ${Math.round(maxBackupUploadBytes / (1024 * 1024))} MB upload limit.`, 'error');
      return;
    }
    if (restoreConfirmText.trim() !== 'RESTORE_MONGODB_BACKUP') {
      showToast('Type RESTORE_MONGODB_BACKUP exactly to confirm restore', 'warning');
      return;
    }
    setBusyAction('restore');
    try {
      const fd = new FormData();
      fd.append('backupFile', backupFile);
      fd.append('dryRun', 'false');
      fd.append('confirmation', 'RESTORE_MONGODB_BACKUP');
      const res = await api.post('/api/system/backup/restore', fd);
      setDryRunResult(res);
      setBackupFile(null);
      setRestoreConfirmText('');
      showToast(
        `Restore complete (${res.restoredCollections} collections, ${res.restoredFiles} GridFS files)`,
        'success'
      );
      loadAll();
    } catch (err: any) {
      showToast(err.message || 'Restore failed', 'error');
    } finally {
      setBusyAction('');
    }
  };

  if (loading) return <LoadingState />;

  return (
    <div className="space-y-4 max-w-5xl">
      <PageHeader
        title="Settings & Administration"
        subtitle="Business profile, configurable categories, wage rules, security sessions, demo data & backups"
      />

      <form onSubmit={saveBusinessSettings} className="space-y-4">
        <Card className="p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              {settingsForm.logoDataUrl && (
                <img src={settingsForm.logoDataUrl} alt="Logo" className="w-10 h-10 rounded-lg object-cover border border-[#383838]" />
              )}
              <div>
                <h3 className="text-sm font-semibold text-white">Business Profile & Branding</h3>
                <p className="text-xs text-[#A3A3A3]">Owner: {admin?.name} ({admin?.email})</p>
              </div>
            </div>
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#2D2D2D] hover:bg-[#383838] text-xs font-medium text-white border border-[#383838] cursor-pointer">
              <Upload className="w-3.5 h-3.5 text-[#F4A261]" /> Select Logo
              <input type="file" accept="image/*" onChange={handleLogoSelected} className="hidden" />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Business Name *" required value={settingsForm.businessName} onChange={e => setSettingsForm({ ...settingsForm, businessName: e.target.value })} />
            <Input label="Tagline *" required value={settingsForm.tagline} onChange={e => setSettingsForm({ ...settingsForm, tagline: e.target.value })} />
            <Input label="Default Daily Wage (₹)" type="number" step="0.01" value={settingsForm.defaultDailyWageInr} onChange={e => setSettingsForm({ ...settingsForm, defaultDailyWageInr: e.target.value })} />
            <Input label="Half-Day Wage Basis Points (5000 = 50%)" type="number" min="0" max="10000" value={settingsForm.halfDayMultiplierBps} onChange={e => setSettingsForm({ ...settingsForm, halfDayMultiplierBps: e.target.value })} />
          </div>

          <h4 className="text-xs font-semibold uppercase tracking-wider text-[#A3A3A3] pt-2">Configurable Categories, Methods & Units</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Textarea label="Order Categories (comma separated)" rows={2} value={settingsForm.orderCategoriesText} onChange={e => setSettingsForm({ ...settingsForm, orderCategoriesText: e.target.value })} />
            <Textarea label="Product Categories (comma separated)" rows={2} value={settingsForm.productCategoriesText} onChange={e => setSettingsForm({ ...settingsForm, productCategoriesText: e.target.value })} />
            <Textarea label="Service Categories (comma separated)" rows={2} value={settingsForm.serviceCategoriesText} onChange={e => setSettingsForm({ ...settingsForm, serviceCategoriesText: e.target.value })} />
            <Textarea label="Material Categories (comma separated)" rows={2} value={settingsForm.materialCategoriesText} onChange={e => setSettingsForm({ ...settingsForm, materialCategoriesText: e.target.value })} />
            <Textarea label="Expense Categories (comma separated)" rows={2} value={settingsForm.expenseCategoriesText} onChange={e => setSettingsForm({ ...settingsForm, expenseCategoriesText: e.target.value })} />
            <div className="space-y-2">
              <Input label="Payment Methods (comma separated)" value={settingsForm.paymentMethodsText} onChange={e => setSettingsForm({ ...settingsForm, paymentMethodsText: e.target.value })} />
              <Input label="Material Units (comma separated)" value={settingsForm.unitsText} onChange={e => setSettingsForm({ ...settingsForm, unitsText: e.target.value })} />
            </div>
          </div>

          <h4 className="text-xs font-semibold uppercase tracking-wider text-[#A3A3A3] pt-2">Automated Reminder Rules</h4>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs text-[#A3A3A3]">
            {[
              ['reminderTwoDaysBefore', '2 Days Before Deadline'],
              ['reminderOnDeadlineDay', 'On Deadline Day'],
              ['overdueOrderAlerts', 'Overdue Order Alerts'],
              ['lowStockAlerts', 'Low Inventory Alerts'],
              ['pendingSalaryAlerts', 'Pending Karigar Salary'],
              ['pendingCustomerPaymentAlerts', 'Pending Customer Dues'],
              ['upcomingEventAlerts', 'Upcoming Event Alerts'],
            ].map(([key, label]) => (
              <label key={key} className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean((settingsForm.notificationPrefs as any)[key])}
                  onChange={e =>
                    setSettingsForm(prev => ({
                      ...prev,
                      notificationPrefs: { ...prev.notificationPrefs, [key]: e.target.checked },
                    }))
                  }
                  className="accent-[#F4A261]"
                />
                {label}
              </label>
            ))}
          </div>

          <div className="flex justify-end">
            <Button type="submit" loading={saving}>Save All Settings</Button>
          </div>
        </Card>
      </form>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-4 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <KeyRound className="w-4 h-4 text-[#F4A261]" /> Security & Password
          </div>
          <form onSubmit={handlePasswordChange} className="space-y-3">
            <Input label="Current Password" type="password" required value={pwForm.currentPassword} onChange={e => setPwForm({ ...pwForm, currentPassword: e.target.value })} />
            <Input label="New Password (min 8 chars)" type="password" required value={pwForm.newPassword} onChange={e => setPwForm({ ...pwForm, newPassword: e.target.value })} />
            <Input label="Confirm New Password" type="password" required value={pwForm.confirmPassword} onChange={e => setPwForm({ ...pwForm, confirmPassword: e.target.value })} />
            <Button type="submit" loading={busyAction === 'pw'}>Update Password</Button>
          </form>

          <form onSubmit={handleRotateRecoveryKey} className="pt-3 border-t border-[#383838] space-y-2">
            <div className="text-xs font-semibold text-white">Regenerate Master Recovery Key</div>
            <div className="flex gap-2">
              <Input type="password" placeholder="Confirm current password" required value={rotPassword} onChange={e => setRotPassword(e.target.value)} className="flex-1" />
              <Button type="submit" variant="secondary" loading={busyAction === 'rot'}>Rotate Key</Button>
            </div>
            {newRecoveryKey && (
              <div className="p-2.5 rounded bg-[#22C55E]/15 border border-[#22C55E]/40 text-xs font-mono text-[#22C55E]">
                New Recovery Key (save safely): {newRecoveryKey}
              </div>
            )}
          </form>
        </Card>

        <Card className="p-4 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Database className="w-4 h-4 text-[#F4A261]" /> Demo Data & Backups
          </div>
          <div className="p-3 rounded-lg bg-[#171717] border border-[#383838] text-xs space-y-2">
            <div className="text-[#A3A3A3]">
              Sample demo records currently in DB:{' '}
              <strong className="text-white">
                {demoStats ? (demoStats.demoOrders || 0) + (demoStats.demoCustomers || 0) + (demoStats.demoKarigars || 0) : 0}
              </strong>{' '}
              core records (
              {demoStats
                ? `${demoStats.demoOrders || 0} orders, ${demoStats.demoCustomers || 0} customers, ${demoStats.demoKarigars || 0} karigars`
                : '0 orders, 0 customers, 0 karigars'}
              , tagged <code>DEMO</code>).
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={handleSeedDemo} loading={busyAction === 'seed'}>
                Load Sample Demo Data
              </Button>
              <Button size="sm" variant="danger" onClick={handleClearDemo} loading={busyAction === 'clear'}>
                <Trash2 className="w-3.5 h-3.5" /> Remove Demo Data Only
              </Button>
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-medium text-white">MongoDB + GridFS Backups</div>
              {backupStatus && (
                <Badge tone="neutral">
                  v{backupStatus.backupVersion} · {backupStatus.collectionsCount} collections · {backupStatus.gridfs?.totalFiles ?? 0} files
                </Badge>
              )}
            </div>
            {backupStatus && (
              <div className="text-[11px] text-[#A3A3A3] space-y-1">
                <div>
                  Database: <code className="text-white">{backupStatus.databaseName}</code> · GridFS Bucket:{' '}
                  <code className="text-white">{backupStatus.gridfs?.bucketName}</code> (
                  {Math.round((backupStatus.gridfs?.totalBytes || 0) / 1024)} KB) · Upload restore cap:{' '}
                  {Math.round((maxBackupUploadBytes || 50 * 1024 * 1024) / (1024 * 1024))} MB
                </div>
                {backupStatus.limits?.exceedsRestoreUploadLimit && (
                  <div className="text-[#F4A261]">
                    Attachment size exceeds ~32 MB; pair JSON exports with MongoDB Atlas snapshots/PITR for full restore.
                  </div>
                )}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                loading={busyAction === 'backup-download'}
                onClick={handleDownloadBackup}
              >
                <Download className="w-3.5 h-3.5 text-[#F4A261]" /> Download Full JSON + GridFS Backup
              </Button>
            </div>

            <div className="pt-3 border-t border-[#383838] space-y-2">
              <div className="text-xs font-medium text-white">Validate &amp; Restore Backup</div>
              <input
                type="file"
                accept=".json,application/json"
                onChange={e => {
                  setBackupFile(e.target.files?.[0] || null);
                  setDryRunResult(null);
                  setRestoreConfirmText('');
                }}
                className="block w-full text-xs text-[#A3A3A3]"
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={!backupFile}
                  loading={busyAction === 'dry-run'}
                  onClick={handleDryRunRestore}
                >
                  Validate &amp; Dry-Run Restore
                </Button>
              </div>

              {dryRunResult?.validation && (
                <div className="p-3 rounded-lg bg-[#171717] border border-[#383838] text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white">
                      {dryRunResult.dryRun ? 'Dry-Run Validation Result' : 'Restore Completed'}
                    </span>
                    <Badge tone={dryRunResult.validation.valid ? 'success' : 'danger'}>
                      {dryRunResult.validation.valid ? 'VALID' : 'INVALID'}
                    </Badge>
                  </div>
                  <div className="text-[11px] text-[#A3A3A3]">
                    Files in backup: {dryRunResult.validation.fileCounts?.totalFiles ?? 0} (
                    {Math.round((dryRunResult.validation.fileCounts?.totalBytes || 0) / 1024)} KB) ·
                    {dryRunResult.dryRun
                      ? ` Would restore: ${dryRunResult.restoredFiles ?? 0}, Skip identical: ${dryRunResult.skippedExistingFiles ?? 0}`
                      : ` Restored collections: ${dryRunResult.restoredCollections}, Files: ${dryRunResult.restoredFiles}`}
                  </div>
                  {dryRunResult.validation.errors?.length > 0 && (
                    <ul className="list-disc list-inside text-[11px] text-[#EF4444] space-y-0.5">
                      {dryRunResult.validation.errors.map((err: string, idx: number) => (
                        <li key={idx}>{err}</li>
                      ))}
                    </ul>
                  )}
                  {dryRunResult.validation.warnings?.length > 0 && (
                    <ul className="list-disc list-inside text-[11px] text-[#F4A261] space-y-0.5">
                      {dryRunResult.validation.warnings.map((warn: string, idx: number) => (
                        <li key={idx}>{warn}</li>
                      ))}
                    </ul>
                  )}
                  {dryRunResult.dryRun && dryRunResult.validation.valid && (
                    <div className="pt-2 border-t border-[#383838] space-y-2">
                      <div className="text-[11px] text-[#A3A3A3]">
                        Type <code className="text-white">RESTORE_MONGODB_BACKUP</code> to replace business collections with this validated backup:
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Input
                          value={restoreConfirmText}
                          onChange={e => setRestoreConfirmText(e.target.value)}
                          placeholder="RESTORE_MONGODB_BACKUP"
                          className="flex-1 min-w-[200px]"
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="danger"
                          disabled={restoreConfirmText.trim() !== 'RESTORE_MONGODB_BACKUP'}
                          loading={busyAction === 'restore'}
                          onClick={handleExecuteRestore}
                        >
                          Execute Restore
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <ShieldCheck className="w-4 h-4 text-[#22C55E]" /> Active Admin Sessions ({sessions.length})
          </div>
          <div className="divide-y divide-[#383838] text-xs">
            {sessions.map(s => (
              <div key={s.id} className="py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-white truncate">
                    {s.device_label || 'Browser Session'} {s.isCurrent ? <Badge tone="success">Current</Badge> : null}
                  </div>
                  <div className="text-[#A3A3A3]">
                    IP: {s.ip_address || '—'} · Last active: {formatDateTime(s.last_seen_at)}
                  </div>
                </div>
                <Button size="sm" variant="ghost" onClick={() => revokeSession(s.id)}>Revoke</Button>
              </div>
            ))}
          </div>
        </Card>

        <Card className="p-4 space-y-2 text-xs">
          <h3 className="text-sm font-semibold text-white">Platform & Integration Status</h3>
          {healthInfo && (
            <div className="space-y-2">
              <div className="flex justify-between py-1 border-b border-[#383838]">
                <span className="text-[#A3A3A3]">Service / DB Status</span>
                <Badge tone={healthInfo.status === 'healthy' ? 'success' : 'danger'}>
                  {healthInfo.service} · {healthInfo.status}
                </Badge>
              </div>
              <div className="flex justify-between py-1 border-b border-[#383838]">
                <span className="text-[#A3A3A3]">GridFS File Bucket</span>
                <Badge tone={healthInfo.gridfs?.ok ? 'success' : 'warning'}>
                  {healthInfo.gridfs?.bucketName || 'prisha_files'} · {healthInfo.gridfs?.ok ? 'Ready' : 'Unavailable'}
                </Badge>
              </div>
              <div className="flex justify-between py-1 border-b border-[#383838]">
                <span className="text-[#A3A3A3]">Timezone / Currency</span>
                <span className="text-white">{healthInfo.timezone} · {settingsForm.currencyCode}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-[#383838]">
                <span className="text-[#A3A3A3]">SMTP Email Recovery</span>
                <Badge tone={healthInfo.integrations?.smtpEmailRecovery === 'configured' ? 'success' : 'warning'}>
                  {healthInfo.integrations?.smtpEmailRecovery === 'configured' ? 'Configured' : 'Not Configured (Using Recovery Key)'}
                </Badge>
              </div>
              <div className="flex justify-between py-1">
                <span className="text-[#A3A3A3]">FCM Background Push</span>
                <Badge tone={healthInfo.integrations?.firebaseCloudMessaging === 'configured' ? 'success' : 'warning'}>
                  {healthInfo.integrations?.firebaseCloudMessaging === 'configured' ? 'Configured' : 'Not Configured (In-App Active)'}
                </Badge>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
