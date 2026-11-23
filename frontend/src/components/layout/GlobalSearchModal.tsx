import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, ShoppingBag, Users, Wrench, Package, MonitorSpeaker, X } from 'lucide-react';
import { api } from '../../lib/api';
import { formatINR } from '../../lib/format';
import { StatusBadge } from '../ui/Primitives';

export function GlobalSearchModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<any>({ orders: [], customers: [], karigars: [], materials: [], equipment: [] });
  const navigate = useNavigate();

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(async () => {
      if (!query.trim()) {
        setResults({ orders: [], customers: [], karigars: [], materials: [], equipment: [] });
        return;
      }
      setLoading(true);
      try {
        const data = await api.get('/api/system/search', { q: query.trim() });
        setResults(data);
      } catch {
        // ignore transient search errors
      } finally {
        setLoading(false);
      }
    }, 180);
    return () => clearTimeout(t);
  }, [query, open]);

  if (!open) return null;

  const go = (path: string) => {
    onClose();
    navigate(path);
  };

  const hasAny =
    results.orders?.length ||
    results.customers?.length ||
    results.karigars?.length ||
    results.materials?.length ||
    results.equipment?.length;

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-start justify-center pt-14 sm:pt-20 px-3" onClick={onClose}>
      <div
        className="w-full max-w-xl bg-[#242424] border border-[#383838] rounded-xl shadow-2xl overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[#383838]">
          <Search className="w-4 h-4 text-[#F4A261]" />
          <input
            autoFocus
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search orders, customers, mobile, karigars, materials, equipment..."
            className="flex-1 bg-transparent text-sm text-white placeholder:text-[#737373] outline-none"
          />
          <button onClick={onClose} className="text-[#A3A3A3] hover:text-white p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[65vh] overflow-y-auto p-3 space-y-3">
          {!query.trim() && (
            <p className="text-xs text-[#A3A3A3] py-6 text-center">
              Type an order code (ORD-...), customer name, mobile number, karigar, or item name.
            </p>
          )}
          {query.trim() && loading && <p className="text-xs text-[#A3A3A3] py-6 text-center">Searching database...</p>}
          {query.trim() && !loading && !hasAny && (
            <p className="text-xs text-[#A3A3A3] py-6 text-center">No matching business records found.</p>
          )}

          {results.orders?.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#A3A3A3] px-2 mb-1">Orders</div>
              <div className="space-y-1">
                {results.orders.map((o: any) => (
                  <button
                    key={o.id}
                    onClick={() => go(`/orders/${o.id}`)}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-[#2D2D2D] text-left"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <ShoppingBag className="w-4 h-4 text-[#F4A261] shrink-0" />
                      <div className="min-w-0">
                        <div className="text-sm text-white font-medium truncate">
                          <span className="text-[#F4A261] font-mono text-xs mr-1.5">{o.order_code}</span>
                          {o.title}
                        </div>
                        <div className="text-xs text-[#A3A3A3] truncate">{o.customer_name_snapshot} · Due {o.due_date}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs font-medium tabular-nums text-white">{formatINR(o.agreed_total_paise)}</span>
                      <StatusBadge status={o.status} />
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {results.customers?.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#A3A3A3] px-2 mb-1">Customers</div>
              <div className="space-y-1">
                {results.customers.map((c: any) => (
                  <button
                    key={c.id}
                    onClick={() => go(`/customers/${c.id}`)}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-[#2D2D2D] text-left"
                  >
                    <div className="flex items-center gap-2">
                      <Users className="w-4 h-4 text-[#22C55E]" />
                      <div>
                        <div className="text-sm text-white font-medium">{c.full_name}</div>
                        <div className="text-xs text-[#A3A3A3]">{c.customer_code} · {c.primary_mobile} {c.city ? `· ${c.city}` : ''}</div>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {results.karigars?.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#A3A3A3] px-2 mb-1">Karigars / Crew</div>
              <div className="space-y-1">
                {results.karigars.map((k: any) => (
                  <button
                    key={k.id}
                    onClick={() => go(`/karigars/${k.id}`)}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-[#2D2D2D] text-left"
                  >
                    <Wrench className="w-4 h-4 text-sky-400" />
                    <div>
                      <div className="text-sm text-white font-medium">{k.full_name}</div>
                      <div className="text-xs text-[#A3A3A3]">{k.karigar_code} · {k.mobile} · {k.work_category || 'Crew'}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {results.materials?.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#A3A3A3] px-2 mb-1">Materials</div>
              <div className="space-y-1">
                {results.materials.map((m: any) => (
                  <button
                    key={m.id}
                    onClick={() => go('/materials')}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-[#2D2D2D] text-left"
                  >
                    <div className="flex items-center gap-2">
                      <Package className="w-4 h-4 text-[#F59E0B]" />
                      <span className="text-sm text-white">{m.name}</span>
                    </div>
                    <span className="text-xs text-[#A3A3A3] tabular-nums">{m.available_qty} {m.unit}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {results.equipment?.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#A3A3A3] px-2 mb-1">Equipment</div>
              <div className="space-y-1">
                {results.equipment.map((eq: any) => (
                  <button
                    key={eq.id}
                    onClick={() => go('/equipment')}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-[#2D2D2D] text-left"
                  >
                    <div className="flex items-center gap-2">
                      <MonitorSpeaker className="w-4 h-4 text-[#F4A261]" />
                      <span className="text-sm text-white">{eq.name}</span>
                    </div>
                    <span className="text-xs text-[#A3A3A3] tabular-nums">{eq.available_qty}/{eq.total_qty} avail</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
