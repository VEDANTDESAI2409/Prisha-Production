const IST_TIMEZONE = 'Asia/Kolkata';

export function nowISO(): string {
  return new Date().toISOString();
}

export function formatDateIST(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find(p => p.type === 'year')!.value;
  const month = parts.find(p => p.type === 'month')!.value;
  const day = parts.find(p => p.type === 'day')!.value;
  return `${year}-${month}-${day}`;
}

export function todayIST(): string {
  return formatDateIST(new Date());
}

export function addDaysIST(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function monthPrefixIST(date: Date = new Date()): string {
  return formatDateIST(date).slice(0, 7); // YYYY-MM
}

export type DateFilterPreset = 'today' | 'week' | 'month' | 'last_month' | 'year' | 'all' | 'custom';

export function resolveDateRange(
  preset?: string,
  customStart?: string,
  customEnd?: string
): { startDate: string | null; endDate: string | null; label: string } {
  const today = todayIST();
  const [y, m] = today.split('-').map(Number);

  switch (preset) {
    case 'today':
      return { startDate: today, endDate: today, label: 'Today' };
    case 'week': {
      // Monday-start week in IST
      const dt = new Date(`${today}T00:00:00+05:30`);
      const dayOfWeek = dt.getUTCDay(); // 0=Sun..6=Sat (with +05:30 offset let's compute via Date.UTC)
      const utcDt = new Date(Date.UTC(y, m - 1, Number(today.slice(8, 10))));
      const dow = utcDt.getUTCDay(); // 0=Sun, 1=Mon
      const diffToMonday = dow === 0 ? -6 : 1 - dow;
      const start = addDaysIST(today, diffToMonday);
      const end = addDaysIST(start, 6);
      return { startDate: start, endDate: end, label: 'This Week' };
    }
    case 'month': {
      const start = `${y}-${String(m).padStart(2, '0')}-01`;
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const end = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
      return { startDate: start, endDate: end, label: 'This Month' };
    }
    case 'last_month': {
      const prevYear = m === 1 ? y - 1 : y;
      const prevMonth = m === 1 ? 12 : m - 1;
      const start = `${prevYear}-${String(prevMonth).padStart(2, '0')}-01`;
      const lastDay = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
      const end = `${prevYear}-${String(prevMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
      return { startDate: start, endDate: end, label: 'Last Month' };
    }
    case 'year': {
      return { startDate: `${y}-01-01`, endDate: `${y}-12-31`, label: 'This Year' };
    }
    case 'custom':
      return {
        startDate: customStart || null,
        endDate: customEnd || null,
        label: 'Custom Range',
      };
    case 'all':
    default:
      return { startDate: null, endDate: null, label: 'All Time' };
  }
}

export function getMonthBuckets(monthsBack = 6): Array<{ key: string; label: string; start: string; end: string }> {
  const today = todayIST();
  const [cy, cm] = today.split('-').map(Number);
  const buckets: Array<{ key: string; label: string; start: string; end: string }> = [];
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  for (let i = monthsBack - 1; i >= 0; i--) {
    const dt = new Date(Date.UTC(cy, cm - 1 - i, 1));
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + 1;
    const key = `${y}-${String(m).padStart(2, '0')}`;
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    buckets.push({
      key,
      label: `${monthNames[m - 1]} ${String(y).slice(2)}`,
      start: `${key}-01`,
      end: `${key}-${String(lastDay).padStart(2, '0')}`,
    });
  }
  return buckets;
}
