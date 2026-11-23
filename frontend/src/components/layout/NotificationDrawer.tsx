import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, CheckCheck, RefreshCw, X, AlertTriangle, Info, ShieldAlert } from 'lucide-react';
import { api } from '../../lib/api';
import { formatDateTimeIST } from '../../lib/format';
import { Button } from '../ui/Primitives';

export function NotificationDrawer({
  open,
  onClose,
  notifications,
  unreadCount,
  onRefresh,
}: {
  open: boolean;
  onClose: () => void;
  notifications: any[];
  unreadCount: number;
  onRefresh: () => Promise<void>;
}) {
  const navigate = useNavigate();
  if (!open) return null;

  const openEntity = async (n: any) => {
    if (!n.is_read) {
      await api.patch(`/api/notifications/${n.id}/read`, { isRead: true }).catch(() => {});
      await onRefresh();
    }
    onClose();
    if (n.entity_type === 'ORDER' && n.entity_id) navigate(`/orders/${n.entity_id}`);
    else if (n.entity_type === 'MATERIAL') navigate('/materials');
    else if (n.entity_type === 'KARIGAR' && n.entity_id) navigate(`/karigars/${n.entity_id}`);
    else navigate('/notifications');
  };

  const markAll = async () => {
    await api.post('/api/notifications/read-all');
    await onRefresh();
  };

  const runCheck = async () => {
    await api.post('/api/notifications/run-sweep');
    await onRefresh();
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60" onClick={onClose}>
      <div
        className="w-full max-w-md bg-[#1B1B1B] border-l border-[#383838] h-full flex flex-col shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="px-4 py-3.5 border-b border-[#383838] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-[#F4A261]" />
            <span className="font-semibold text-sm text-white">Notifications</span>
            {unreadCount > 0 && (
              <span className="px-1.5 py-0.5 text-[11px] font-semibold bg-[#F4A261] text-[#111111] rounded-full">
                {unreadCount}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="ghost" onClick={runCheck} title="Run reminder check">
              <RefreshCw className="w-3.5 h-3.5" />
            </Button>
            {unreadCount > 0 && (
              <Button size="sm" variant="ghost" onClick={markAll} title="Mark all read">
                <CheckCheck className="w-3.5 h-3.5" />
              </Button>
            )}
            <button onClick={onClose} className="p-1 text-[#A3A3A3] hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#383838]">
          {notifications.length === 0 ? (
            <div className="py-12 text-center text-sm text-[#A3A3A3]">No reminders or alerts yet.</div>
          ) : (
            notifications.slice(0, 30).map(n => {
              const Icon = n.severity === 'DANGER' ? ShieldAlert : n.severity === 'WARNING' ? AlertTriangle : Info;
              const color =
                n.severity === 'DANGER'
                  ? 'text-[#EF4444]'
                  : n.severity === 'WARNING'
                  ? 'text-[#F59E0B]'
                  : 'text-[#F4A261]';
              return (
                <button
                  key={n.id}
                  onClick={() => openEntity(n)}
                  className={`w-full text-left px-4 py-3 hover:bg-[#242424] transition-colors flex gap-3 ${
                    n.is_read ? 'opacity-65' : 'bg-[#242424]/50'
                  }`}
                >
                  <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${color}`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white truncate">{n.title}</span>
                      {!n.is_read && <span className="w-2 h-2 rounded-full bg-[#F4A261] shrink-0" />}
                    </div>
                    <p className="text-xs text-[#A3A3A3] mt-0.5 leading-relaxed">{n.message}</p>
                    <div className="text-[10px] text-[#737373] mt-1">{formatDateTimeIST(n.created_at)}</div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="p-3 border-t border-[#383838]">
          <Button
            variant="secondary"
            className="w-full"
            onClick={() => {
              onClose();
              navigate('/notifications');
            }}
          >
            Open Full Notification Center
          </Button>
        </div>
      </div>
    </div>
  );
}
