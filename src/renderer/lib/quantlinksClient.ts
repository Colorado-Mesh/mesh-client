// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import type {
  QuantlinksCalls,
  QuantlinksGrant,
  QuantlinksMethod,
  QuantlinksResult,
} from '@/shared/quantlinks-types';
import { MS_PER_SECOND } from '@/shared/timeConstants';

import { logCaughtDebug } from './caughtErrorPolicy';
import { tDynamic } from './i18nKeys';
import type { Translate } from './translateTypes';

class QuantlinksError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** Calls the sidecar without ever rejecting. */
export async function quantlinksCall<M extends QuantlinksMethod>(
  method: M,
  params: QuantlinksCalls[M]['params'],
): Promise<QuantlinksResult<QuantlinksCalls[M]['result']>> {
  try {
    return await window.electronAPI.quantlinks.call(method, params);
  } catch (err) {
    logCaughtDebug('quantlinks', err, method);
    const limited = err instanceof Error && err.message.includes('rate limit');
    return { ok: false, code: limited ? 'busy' : 'internal' };
  }
}

/** Calls the sidecar and throws a {@link QuantlinksError} on refusal. */
export async function quantlinks<M extends QuantlinksMethod>(
  method: M,
  params: QuantlinksCalls[M]['params'],
): Promise<QuantlinksCalls[M]['result']> {
  const result = await quantlinksCall(method, params);
  if (!result.ok) throw new QuantlinksError(result.code);
  return result.value;
}

export function quantlinksCode(err: unknown): string {
  return err instanceof QuantlinksError ? err.code : 'internal';
}

const KNOWN_ERRORS = new Set([
  'missing',
  'offline',
  'stopped',
  'busy',
  'denied',
  'revoked',
  'expired',
  'authentication',
  'invalid',
  'conflict',
  'approval-required',
  'unsupported',
  'unavailable',
  'storage',
  'too-large',
  'bad-file',
  'not-enrolled',
  'internal',
]);

export function quantlinksErrorText(t: Translate, code: string): string {
  const known = code === 'binding-mismatch' ? 'authentication' : code;
  return tDynamic(t, `quantlinks.errors.${KNOWN_ERRORS.has(known) ? known : 'internal'}`);
}

/** Translates a wire enum, showing unknown values from newer nodes verbatim. */
export function quantlinksLabel(
  t: Translate,
  group: string,
  known: readonly string[],
  value: string,
): string {
  return known.includes(value) ? tDynamic(t, `quantlinks.${group}.${value}`) : value;
}

export function quantlinksAllows(grant: QuantlinksGrant | null, capability: string): boolean {
  return grant?.rules.some((rule) => rule.capability === capability) ?? false;
}

export function shortId(id: string): string {
  return id.length > 24 ? `${id.slice(0, 16)}…` : id;
}

export function formatSize(bytes: number, locale: string): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: units[unit],
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(value);
}

export function formatDate(seconds: number, locale: string): string {
  return new Date(seconds * MS_PER_SECOND).toLocaleString(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
