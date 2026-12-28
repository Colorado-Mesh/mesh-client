// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
/** Quantlinks integration wire types. Keys and grants never enter this DTO layer. */

export type QuantlinksProtectionMode = 'personal-endpoint' | 'service-terminated';

export interface QuantlinksStatus {
  configured: boolean;
  /** Public ML-KEM device key encoded as provider bytes for owner enrollment. */
  deviceKey?: number[];
}

export interface QuantlinksPairingInfo {
  id: string;
  label: string;
  /** Six-digit authenticating string the owner compares on the quantlinks node. */
  sas: string;
  expiresAt: number;
}

export interface QuantlinksPairingPollResult {
  approved: boolean;
  id?: string;
  grantId?: string;
}

export interface QuantlinksResourceSnapshot {
  id: string;
  kind: string;
  revision: number;
  desired: Record<string, unknown>;
  observed: Record<string, unknown>;
}

export interface QuantlinksObjectSummary {
  id: number[];
  recipient: {
    mode: QuantlinksProtectionMode;
    mailbox: string;
  };
  sealed_size: number;
  created_at: number;
  expires_at: number;
}

export interface QuantlinksRemoteInvitation {
  id: number[];
  server: number[];
  endpoint: string;
  secret: number[];
  service?: number[];
  tls_fingerprint?: number[];
  certificate_der?: number[];
  issued_at: number;
  expires_at: number;
  signature: number[];
}

export function isQuantlinksProtectionMode(value: unknown): value is QuantlinksProtectionMode {
  return value === 'personal-endpoint' || value === 'service-terminated';
}

/** Human-readable protection statement; never implies node blindness for service mode. */
export function quantlinksProtectionLabel(mode: QuantlinksProtectionMode): string {
  return mode === 'personal-endpoint'
    ? 'Protected end to end: this device decrypts personal content.'
    : 'Protected to the node: the quantlinks node can read this content.';
}

export function isQuantlinksRemoteInvitation(value: unknown): value is QuantlinksRemoteInvitation {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.endpoint === 'string' &&
    candidate.endpoint.length > 0 &&
    candidate.endpoint.length <= 512 &&
    typeof candidate.issued_at === 'number' &&
    typeof candidate.expires_at === 'number' &&
    Array.isArray(candidate.secret)
  );
}
