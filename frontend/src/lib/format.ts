export function formatINR(paise: number | bigint | null | undefined): string {
  const rupees = Number(paise || 0) / 100;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(rupees);
}

export function paiseToRupeesInput(paise: number | null | undefined): string {
  if (paise === null || paise === undefined) return '';
  const r = Number(paise) / 100;
  return Number.isInteger(r) ? String(r) : r.toFixed(2);
}

export function rupeesInputToPaise(val: string | number): number {
  const num = typeof val === 'number' ? val : Number(String(val || '').replace(/,/g, '').trim());
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100);
}

export function todayIST(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find(p => p.type === 'year')!.value;
  const m = parts.find(p => p.type === 'month')!.value;
  const d = parts.find(p => p.type === 'day')!.value;
  return `${y}-${m}-${d}`;
}

export function currentMonthIST(): string {
  return todayIST().slice(0, 7);
}

export function formatDateShort(iso?: string | null): string {
  if (!iso) return '-';
  const d = iso.slice(0, 10);
  const [y, m, day] = d.split('-');
  if (!y || !m || !day) return iso;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${Number(day)} ${months[Number(m) - 1] || m} ${y}`;
}

export function formatDateTimeIST(iso?: string | null): string {
  if (!iso) return '-';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export const formatPaise = formatINR;
export const paiseToInputInr = paiseToRupeesInput;
export const formatDate = formatDateShort;
export const formatDateTime = formatDateTimeIST;

export const ORDER_TYPE_LABELS: Record<string, string> = {
  YOUTUBE_LIVE: 'YouTube Live',
  PRODUCT: 'Product Order',
  SERVICE: 'Service / Work',
  EVENT_PRODUCTION: 'Event / Production',
  CUSTOM: 'Custom Order',
};

export const ORDER_SOURCE_LABELS: Record<string, string> = {
  YOUTUBE_LIVE: 'YouTube Live',
  WHATSAPP: 'WhatsApp',
  PHONE_CALL: 'Phone Call',
  DIRECT: 'Direct Customer',
  INSTAGRAM: 'Instagram',
  OTHER: 'Other',
};

export const ORDER_STATUS_LABELS: Record<string, string> = {
  NEW: 'New',
  CONFIRMED: 'Confirmed',
  MATERIAL_PENDING: 'Material Pending',
  ASSIGNED: 'Assigned',
  IN_PROGRESS: 'In Progress',
  READY: 'Ready',
  COMPLETED: 'Completed',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

export const ORDER_STATUS_FLOW = [
  'NEW',
  'CONFIRMED',
  'MATERIAL_PENDING',
  'ASSIGNED',
  'IN_PROGRESS',
  'READY',
  'COMPLETED',
  'DELIVERED',
  'CANCELLED',
] as const;

export const PRIORITY_LABELS: Record<string, string> = {
  LOW: 'Low',
  MEDIUM: 'Medium',
  HIGH: 'High',
  URGENT: 'Urgent',
};

export const PAYMENT_TYPE_LABELS: Record<string, string> = {
  DAILY_WAGE: 'Daily Wage',
  FIXED_PER_ORDER: 'Fixed Per Order',
  CUSTOM: 'Custom Payment',
};
