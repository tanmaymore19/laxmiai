import { Timestamp } from 'firebase/firestore';

export function formatInr(amount: number, decimals = 2): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(safe);
}

export function formatSignedInr(amount: number, decimals = 2): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const formatted = formatInr(Math.abs(safe), decimals);
  if (safe > 0.004) return `+${formatted}`;
  if (safe < -0.004) return `-${formatted}`;
  return formatted;
}

export function formatCryptoQty(qty: number): string {
  if (!Number.isFinite(qty) || qty === 0) return '0';
  if (qty >= 100) return qty.toFixed(2);
  if (qty >= 1) return qty.toFixed(4);
  return qty.toFixed(6);
}

export function formatSignedPct(pct: number): string {
  const safe = Number.isFinite(pct) ? pct : 0;
  const sign = safe > 0 ? '+' : '';
  return `${sign}${safe.toFixed(2)}%`;
}

export function formatTimestamp(ts?: Timestamp | null): string {
  if (!ts || typeof ts.toDate !== 'function') return 'Just now';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(ts.toDate());
}
