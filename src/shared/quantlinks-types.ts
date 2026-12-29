// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
/** Quantlinks integration wire types. Keys and grants never enter this DTO layer. */

export type QuantlinksProtectionMode = 'personal-endpoint' | 'service-terminated';
export const QUANTLINKS_PRESETS = ['observe', 'receive', 'messaging', 'manage'] as const;
export type QuantlinksPreset = (typeof QUANTLINKS_PRESETS)[number];
export const QUANTLINKS_RESOURCE_KINDS = ['node', 'interface', 'radio', 'path'] as const;
export type QuantlinksResourceKind = (typeof QUANTLINKS_RESOURCE_KINDS)[number];
export type QuantlinksStage = 'pending' | 'applied' | 'denied' | 'cancelled' | 'expired' | 'failed';

/** Largest media range one call may return; matches the sidecar. */
export const QUANTLINKS_MAX_RANGE = 2 * 1024 * 1024;

export interface QuantlinksRule {
  capability: string;
  resources: { kind: string; id: string | null }[];
}

export interface QuantlinksGrant {
  id: string;
  node: string;
  /** Remote socket address, or null for a node on this computer. */
  remote: string | null;
  expiresAt: number;
  expired: boolean;
  revoked: boolean;
  epoch: number;
  rules: QuantlinksRule[];
  mailbox: string | null;
}

export interface QuantlinksDirectory {
  identity: string;
  version: number;
  expiresAt: number;
  stale: boolean;
  node: string | null;
  mailbox: string | null;
  devices: string[];
  nodeDevices: string[];
}

export interface QuantlinksIdentity {
  deviceId: string | null;
  fingerprint: string | null;
  enrolled: boolean;
  mailbox: string | null;
  directory: QuantlinksDirectory | null;
}

export interface QuantlinksStatus {
  application: string;
  grant: QuantlinksGrant | null;
  identity: QuantlinksIdentity;
}

export interface QuantlinksPairing {
  id: string;
  label: string;
  /** Authenticating string the owner compares on the quantlinks node. */
  sas: string;
  expiresAt: number;
}

export interface QuantlinksResource {
  id: string;
  kind: string;
  revision: number;
  desired: Record<string, unknown>;
  observed: Record<string, unknown>;
}

export interface QuantlinksOperation {
  id: string;
  operation: string;
  resource: string | null;
  digest?: string | null;
  expiresAt: number;
  stage: QuantlinksStage;
}

export interface QuantlinksSubmitted {
  applied: boolean;
  operation?: QuantlinksOperation;
}

export interface QuantlinksObject {
  id: string;
  mailbox: string;
  mode: QuantlinksProtectionMode;
  size: number;
  createdAt: number;
  expiresAt: number;
}

export interface QuantlinksObjectInfo {
  filename: string;
  mediaType: string;
  length: number;
  mode: QuantlinksProtectionMode;
  sender: string;
}

export interface QuantlinksTransfer {
  id: string;
  direction: 'download' | 'upload';
  state: 'queued' | 'running' | 'paused' | 'failed' | 'done';
  objectId: string;
  mailbox: string;
  mode: QuantlinksProtectionMode;
  filename: string | null;
  mediaType: string | null;
  done: number;
  total: number;
  resumedFrom: number;
  destination: string | null;
  node: string | null;
  directoryVersion: number | null;
  error: string | null;
}

export interface QuantlinksDelivery {
  state: 'queued' | 'sending' | 'delivered' | 'unknown';
  sent: number;
  attempts: number;
  refusal: string | null;
}

export interface QuantlinksEndpoint {
  serviceId: string;
  kind: string;
  hosted: boolean;
  active: number;
}

export interface QuantlinksPath {
  scope: 'local' | 'remote' | 'relayed';
  protection: 'end-to-end';
  legs: {
    kind: 'application-data' | 'headless-relay' | 'mesh';
    transport: 'ipc' | 'quic' | 'mesh-link' | 'mesh-route' | 'unknown';
    from: string;
    to: string;
    rtt_ms?: number | null;
    route?: { next_hop: string; hops: number } | null;
  }[];
  relays: string[];
  unknown_hops: boolean;
  complete: boolean;
  usable: boolean;
  rtt_ms?: number | null;
  fast_path: 'not-applicable' | 'absent' | 'direct' | 'relayed';
}

export interface QuantlinksCall<P, R> {
  params: P;
  result: R;
}
export type QuantlinksEmpty = Record<string, never>;
export interface QuantlinksRef {
  id: string;
}
export interface QuantlinksObjectRef {
  objectId: string;
  mailbox: string;
}
export interface QuantlinksPresetChoice {
  preset: QuantlinksPreset;
  mailbox?: string;
}

/** Every call the renderer may make. File paths are chosen in main-owned dialogs. */
export interface QuantlinksCalls {
  status: QuantlinksCall<QuantlinksEmpty, QuantlinksStatus>;
  connect: QuantlinksCall<
    QuantlinksEmpty,
    { online: boolean; error: string | null; status: QuantlinksStatus }
  >;
  preset: QuantlinksCall<QuantlinksPresetChoice, { rules: QuantlinksRule[]; arguments: string[] }>;
  pairLocal: QuantlinksCall<QuantlinksEmpty, QuantlinksPairing>;
  pairRemote: QuantlinksCall<QuantlinksEmpty, QuantlinksPairing>;
  pairPoll: QuantlinksCall<QuantlinksEmpty, { approved: boolean; status: QuantlinksStatus | null }>;
  pairCancel: QuantlinksCall<QuantlinksEmpty, QuantlinksEmpty>;
  listResources: QuantlinksCall<
    { kind: QuantlinksResourceKind },
    { resources: QuantlinksResource[] }
  >;
  applyChange: QuantlinksCall<
    { resource: string; revision: number; set: Record<string, string | number | boolean> },
    QuantlinksSubmitted & { resource?: QuantlinksResource }
  >;
  operations: QuantlinksCall<QuantlinksEmpty, { operations: QuantlinksOperation[] }>;
  cancelOperation: QuantlinksCall<QuantlinksRef, QuantlinksOperation>;
  requestPreset: QuantlinksCall<QuantlinksPresetChoice, QuantlinksOperation>;
  adoptGrant: QuantlinksCall<QuantlinksRef, QuantlinksStatus>;
  enrollRequest: QuantlinksCall<
    { deviceId: string; save?: boolean },
    { request: string; identity: QuantlinksIdentity }
  >;
  enrollCheck: QuantlinksCall<{ target: string }, QuantlinksIdentity>;
  enrollImport: QuantlinksCall<
    QuantlinksEmpty,
    QuantlinksSubmitted & { identity: QuantlinksIdentity; published?: boolean; error?: string }
  >;
  forgetIdentity: QuantlinksCall<QuantlinksEmpty, QuantlinksIdentity>;
  listObjects: QuantlinksCall<{ mailbox: string }, { objects: QuantlinksObject[] }>;
  inspect: QuantlinksCall<QuantlinksObjectRef, QuantlinksObjectInfo>;
  download: QuantlinksCall<QuantlinksObjectRef, QuantlinksTransfer>;
  resolve: QuantlinksCall<{ target: string }, QuantlinksDirectory & { destination: string | null }>;
  send: QuantlinksCall<{ target: string; identity: string }, QuantlinksTransfer>;
  sendToService: QuantlinksCall<{ node?: string }, QuantlinksTransfer>;
  delivery: QuantlinksCall<{ node: string; objectId: string }, QuantlinksDelivery>;
  transfers: QuantlinksCall<QuantlinksEmpty, { transfers: QuantlinksTransfer[] }>;
  pauseTransfer: QuantlinksCall<QuantlinksRef, QuantlinksEmpty>;
  resumeTransfer: QuantlinksCall<QuantlinksRef, QuantlinksTransfer>;
  discardTransfer: QuantlinksCall<QuantlinksRef, QuantlinksEmpty>;
  endpoints: QuantlinksCall<QuantlinksEmpty, { endpoints: QuantlinksEndpoint[] }>;
  probePath: QuantlinksCall<{ service: string; node?: string }, QuantlinksPath>;
  mediaOpen: QuantlinksCall<QuantlinksObjectRef, QuantlinksObjectInfo & { handle: number }>;
  mediaRead: QuantlinksCall<
    { handle: number; offset: number; length: number },
    { offset: number; bytes: Uint8Array; fetched: number }
  >;
  mediaClose: QuantlinksCall<{ handle: number }, QuantlinksEmpty>;
}

export type QuantlinksMethod = keyof QuantlinksCalls;

/** `dismissed` means the user closed a file dialog. */
export type QuantlinksResult<T> = { ok: true; value: T } | { ok: false; code: string };

export type QuantlinksEvent =
  | { event: 'transfer'; data: QuantlinksTransfer }
  | { event: 'revoked'; data: { epoch: number } }
  | { event: 'stopped'; data: QuantlinksEmpty };

export interface QuantlinksApi {
  call: <M extends QuantlinksMethod>(
    method: M,
    params: QuantlinksCalls[M]['params'],
  ) => Promise<QuantlinksResult<QuantlinksCalls[M]['result']>>;
  onEvent: (listener: (event: QuantlinksEvent) => void) => () => void;
}
