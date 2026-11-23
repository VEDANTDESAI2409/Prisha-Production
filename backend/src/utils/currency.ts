/**
 * Integer-paise financial arithmetic utilities.
 * ₹1.00 = 100 paise. Never perform floating-point money math in SQL or JS totals.
 */

export function rupeesToPaise(rupees: number | string | null | undefined): number {
  if (rupees === null || rupees === undefined || rupees === '') return 0;
  const num = typeof rupees === 'string' ? Number(rupees.replace(/,/g, '').trim()) : Number(rupees);
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid currency value: ${rupees}`);
  }
  return Math.round(num * 100);
}

export function paiseToRupees(paise: number | bigint | null | undefined): number {
  if (paise === null || paise === undefined) return 0;
  return Number(paise) / 100;
}

const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

export function formatINR(paise: number | bigint | null | undefined): string {
  const rupees = paiseToRupees(paise);
  return inrFormatter.format(rupees);
}

export function ensureNonNegInt(value: unknown, fieldName = 'amount'): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
    throw new Error(`${fieldName} must be a non-negative integer (paise)`);
  }
  return n;
}
