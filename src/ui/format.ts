import type { ParseRecord } from '../shared/types';

/** Local wall-clock time in a compact, human-friendly form. */
export function formatDateTime(timestamp?: number | null): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return '—';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}

export function formatClock(timestamp?: number | null): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return '—';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleTimeString();
  }
}

/** Countdown copy for a parse result. Missing expiry metadata falls back to the service text. */
export function formatExpiry(
  record: Pick<ParseRecord, 'expiration' | 'expires'>,
  now: number = Date.now(),
): string {
  const expiration = record.expiration;
  if (typeof expiration === 'number' && Number.isFinite(expiration) && expiration > 0) {
    const remaining = expiration - now;
    if (remaining <= 0) return '已过期';
    if (remaining <= 60_000) return `${Math.max(1, Math.ceil(remaining / 1000))} 秒后过期`;
    if (remaining <= 3_600_000) return `${Math.max(1, Math.ceil(remaining / 60_000))} 分钟后过期`;
    return `有效至 ${formatDateTime(expiration)}`;
  }
  const expires = record.expires?.trim();
  if (expires) return `服务端有效期至 ${expires}`;
  return '有效期以网盘为准';
}

export function formatLongDateTime(timestamp?: number | null): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return '—';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}

export function compactCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 100_000) return `${Math.floor(value / 10_000)} 万`;
  return value.toLocaleString('zh-CN');
}

export function truncateText(text: string, maxLength: number): string {
  const clean = text.trim();
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}
