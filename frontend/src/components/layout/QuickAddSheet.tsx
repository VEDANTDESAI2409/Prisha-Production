import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ShoppingBag, UserPlus, ReceiptIndianRupee, Wallet, CalendarCheck2, X } from 'lucide-react';

export function QuickAddSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  if (!open) return null;

  const actions = [
    { label: 'New Order', sub: 'YouTube Live, Product, Service or Event', icon: ShoppingBag, to: '/orders/new', color: 'text-[#F4A261]' },
    { label: 'New Customer', sub: 'Add client to directory', icon: UserPlus, to: '/customers?new=1', color: 'text-[#22C55E]' },
    { label: 'New Expense', sub: 'Order or business overhead cost', icon: ReceiptIndianRupee, to: '/expenses?new=1', color: 'text-[#F59E0B]' },
    { label: 'Record Payment', sub: 'Customer payment receipt', icon: Wallet, to: '/customer-payments?new=1', color: 'text-sky-400' },
    { label: 'Mark Attendance', sub: 'Daily karigar register', icon: CalendarCheck2, to: '/attendance', color: 'text-[#F4A261]' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 md:items-center" onClick={onClose}>
      <div
        className="w-full max-w-md bg-[#242424] border border-[#383838] rounded-t-2xl md:rounded-xl p-4 space-y-2 shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-2 border-b border-[#383838]">
          <span className="text-sm font-semibold text-white">Quick Actions</span>
          <button onClick={onClose} className="p-1 text-[#A3A3A3] hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="grid grid-cols-1 gap-1.5 pt-1">
          {actions.map(a => (
            <button
              key={a.label}
              onClick={() => {
                onClose();
                navigate(a.to);
              }}
              className="flex items-center gap-3 p-3 rounded-xl bg-[#1D1D1D] hover:bg-[#2D2D2D] border border-[#383838] text-left transition-colors"
            >
              <div className="w-9 h-9 rounded-lg bg-[#242424] flex items-center justify-center shrink-0">
                <a.icon className={`w-4 h-4 ${a.color}`} />
              </div>
              <div>
                <div className="text-sm font-medium text-white">{a.label}</div>
                <div className="text-xs text-[#A3A3A3]">{a.sub}</div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
