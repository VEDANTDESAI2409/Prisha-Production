import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, BellOff, BellRing, CheckCheck, RefreshCw, AlertTriangle } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { formatDateTime } from '../lib/format';
import {
  attachForegroundPushListener,
  enableWebPush,
  getWebPushState,
  unregisterWebPush,
} from '../lib/pushNotifications';
import { Badge, Button, Card, EmptyState, LoadingState, PageHeader } from '../components/ui/Primitives';

export function NotificationsPage() {
  const { showToast } = useToast();
  const [tab, setTab] = useState<'inbox' | 'logs'>('inbox');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [fcmConfigured, setFcmConfigured] = useState(false);
  const [registeredDevices, setRegisteredDevices] = useState(0);
  const [pushState, setPushState] = useState(() => getWebPushState());
  const [pushBusy, setPushBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sweeping, setSweeping] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const [notRes, logRes] = await Promise.all([
        api.get(`/api/notifications?unreadOnly=${unreadOnly}`),
        api.get('/api/notifications/logs'),
      ]);
      setNotifications(notRes.notifications || []);
      setFcmConfigured(Boolean(notRes.pushStatus?.fcmConfigured));
      setRegisteredDevices(Number(notRes.pushStatus?.registeredDevices || 0));
      setLogs(logRes.logs || []);
    } catch (err: any) {
      showToast(err.message || 'Failed to load notifications', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [unreadOnly]);

  useEffect(() => {
    let cleanup = () => {};
    attachForegroundPushListener((title, body) => {
      showToast(`${title}${body ? `: ${body}` : ''}`, 'info');
      load();
    }).then(fn => {
      cleanup = fn;
    });
    return () => cleanup();
  }, []);

  const handleEnablePush = async () => {
    setPushBusy(true);
    try {
      const res = await enableWebPush();
      setPushState(getWebPushState());
      showToast(res.message, res.ok ? 'success' : res.status === 'unconfigured' ? 'info' : 'error');
      if (res.ok) load();
    } finally {
      setPushBusy(false);
    }
  };

  const handleDisablePush = async () => {
    setPushBusy(true);
    try {
      await unregisterWebPush({ disablePreference: true });
      setPushState(getWebPushState());
      showToast('Push notifications disabled for this device', 'info');
      load();
    } finally {
      setPushBusy(false);
    }
  };

  const handleSweep = async () => {
    setSweeping(true);
    try {
      const res = await api.post('/api/notifications/run-sweep');
      showToast(`Reminder sweep completed: ${res.created ?? 0} new alert(s) generated`, 'success');
      load();
    } catch (err: any) {
      showToast(err.message || 'Sweep failed', 'error');
    } finally {
      setSweeping(false);
    }
  };

  const markRead = async (id: string) => {
    await api.patch(`/api/notifications/${id}/read`, { isRead: true });
    load();
  };

  const markAllRead = async () => {
    await api.post('/api/notifications/read-all');
    showToast('All notifications marked as read', 'success');
    load();
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Notifications & Reminders"
        subtitle="Asia/Kolkata automated reminders for 2-day deadlines, overdue orders, low stock, pending salaries & customer dues"
        actions={
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={handleSweep} loading={sweeping}>
              <RefreshCw className="w-3.5 h-3.5" /> Run Reminder Check Now
            </Button>
            <Button size="sm" onClick={markAllRead}>
              <CheckCheck className="w-3.5 h-3.5" /> Mark All Read
            </Button>
          </div>
        }
      />

      <Card className="p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <BellRing className="w-4 h-4 text-[#F4A261]" />
              Browser & Mobile Push Alerts (FCM HTTP v1)
            </div>
            <p className="text-xs text-[#A3A3A3]">
              Registered devices: <strong className="text-white">{registeredDevices}</strong> ·{' '}
              Server FCM:{' '}
              <strong className={fcmConfigured ? 'text-[#22C55E]' : 'text-[#F59E0B]'}>
                {fcmConfigured ? 'Configured' : 'Not Configured'}
              </strong>{' '}
              · Web Push SDK:{' '}
              <strong className={pushState.configured ? 'text-[#22C55E]' : 'text-[#F59E0B]'}>
                {pushState.configured ? 'Configured' : 'Not Configured'}
              </strong>{' '}
              · Browser permission:{' '}
              <strong className="text-white">{pushState.permission}</strong>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {pushState.enabled ? (
              <Button size="sm" variant="secondary" onClick={handleDisablePush} loading={pushBusy}>
                <BellOff className="w-3.5 h-3.5" /> Disable Push on This Device
              </Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                onClick={handleEnablePush}
                loading={pushBusy}
                disabled={!pushState.supported || !pushState.configured || pushState.permission === 'denied'}
              >
                <BellRing className="w-3.5 h-3.5 text-[#F4A261]" /> Enable Push on This Device
              </Button>
            )}
          </div>
        </div>

        {(!fcmConfigured || !pushState.configured || !pushState.supported || pushState.permission === 'denied') && (
          <div className="p-2.5 rounded-lg bg-[#F59E0B]/10 border border-[#F59E0B]/30 text-xs text-[#F59E0B] flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              {!pushState.supported ? (
                <span>
                  This browser does not support Web Push notifications. In-app reminder alerts remain fully active.
                </span>
              ) : pushState.permission === 'denied' ? (
                <span>
                  Notification permission is blocked for this browser. Enable notifications in site settings to register this device, while in-app alerts continue normally.
                </span>
              ) : (
                <span>
                  In-app reminder alerts remain active. To enable background browser/PWA push, configure backend{' '}
                  <code>FCM_PROJECT_ID</code>, <code>FCM_CLIENT_EMAIL</code>, <code>FCM_PRIVATE_KEY</code> and frontend{' '}
                  <code>VITE_FIREBASE_*</code> keys per <code>docs/SETUP.md</code>.
                </span>
              )}
            </div>
          </div>
        )}
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 bg-[#111111] p-1 rounded-lg border border-[#383838] text-xs">
          <button
            onClick={() => setTab('inbox')}
            className={`px-3 py-1.5 rounded-md font-medium ${tab === 'inbox' ? 'bg-[#F4A261] text-[#111111]' : 'text-[#A3A3A3]'}`}
          >
            Inbox ({notifications.length})
          </button>
          <button
            onClick={() => setTab('logs')}
            className={`px-3 py-1.5 rounded-md font-medium ${tab === 'logs' ? 'bg-[#F4A261] text-[#111111]' : 'text-[#A3A3A3]'}`}
          >
            Delivery & Retry Logs ({logs.length})
          </button>
        </div>

        {tab === 'inbox' && (
          <label className="flex items-center gap-2 text-xs text-[#A3A3A3] cursor-pointer">
            <input type="checkbox" checked={unreadOnly} onChange={e => setUnreadOnly(e.target.checked)} className="accent-[#F4A261]" />
            Unread only
          </label>
        )}
      </div>

      {loading ? (
        <LoadingState />
      ) : tab === 'inbox' ? (
        notifications.length === 0 ? (
          <EmptyState icon={Bell} title="No notifications" description="Click 'Run Reminder Check Now' to evaluate deadlines, low stock & pending balances." />
        ) : (
          <Card className="divide-y divide-[#383838]">
            {notifications.map(n => (
              <div key={n.id} className={`p-3.5 flex items-start justify-between gap-3 ${!n.is_read ? 'bg-[#2D2D2D]/40' : ''}`}>
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Badge tone={n.severity === 'DANGER' ? 'danger' : n.severity === 'WARNING' ? 'warning' : 'info'}>
                      {n.type.replace(/_/g, ' ')}
                    </Badge>
                    <span className="text-sm font-medium text-white">{n.title}</span>
                    {!n.is_read && <span className="w-2 h-2 rounded-full bg-[#F4A261]" />}
                  </div>
                  <p className="text-xs text-[#A3A3A3]">{n.message}</p>
                  <div className="text-[11px] text-[#737373]">{formatDateTime(n.created_at)}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {n.entity_type === 'ORDER' && n.entity_id && (
                    <Link to={`/orders/${n.entity_id}`} className="text-xs text-[#F4A261] hover:underline">
                      Open Order →
                    </Link>
                  )}
                  {!n.is_read && (
                    <Button size="sm" variant="ghost" onClick={() => markRead(n.id)}>
                      Mark Read
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </Card>
        )
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#383838] bg-[#1F1F1F] text-[#A3A3A3]">
                  <th className="py-2 px-3">Time</th>
                  <th className="py-2 px-3">Notification</th>
                  <th className="py-2 px-3">Channel</th>
                  <th className="py-2 px-3">Status</th>
                  <th className="py-2 px-3">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#383838]">
                {logs.map(l => (
                  <tr key={l.id}>
                    <td className="py-2 px-3 text-[#A3A3A3]">{formatDateTime(l.created_at)}</td>
                    <td className="py-2 px-3 text-white">{l.notification_title || l.notification_id}</td>
                    <td className="py-2 px-3"><Badge>{l.channel}</Badge></td>
                    <td className="py-2 px-3">
                      <Badge tone={l.status === 'DELIVERED' || l.status === 'SENT' ? 'success' : l.status === 'FAILED' ? 'danger' : 'neutral'}>
                        {l.status}
                      </Badge>
                    </td>
                    <td className="py-2 px-3 text-[#A3A3A3]">{l.detail || `Retries: ${l.retry_count ?? 0}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
