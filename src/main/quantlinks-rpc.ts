// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import {
  QUANTLINKS_MAX_RANGE,
  QUANTLINKS_PRESETS,
  QUANTLINKS_RESOURCE_KINDS,
  type QuantlinksMethod,
  type QuantlinksResult,
} from '../shared/quantlinks-types';

type Params = Record<string, unknown>;
type Field = (value: unknown) => boolean;
interface Spec {
  method?: string;
  fields?: Record<string, Field>;
  /** Adds paths chosen in dialogs; null when dismissed or refused. */
  choose?: (params: Params) => Promise<Params | null>;
  convert?: (result: Params) => unknown;
}

export interface QuantlinksHost {
  call: (method: string, params: Record<string, unknown>) => Promise<QuantlinksResult<unknown>>;
  openPath: (kind: 'file' | 'directory') => Promise<string | null>;
  savePath: (suggested: string) => Promise<string | null>;
}

const DISMISSED = { ok: false, code: 'dismissed' } as const;

function text(max: number): Field {
  return (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}
const optional =
  (field: Field): Field =>
  (value) =>
    value === undefined || field(value);
const oneOf =
  (allowed: readonly string[]): Field =>
  (value) =>
    typeof value === 'string' && allowed.includes(value);
const whole =
  (min: number, max: number): Field =>
  (value) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
const flag: Field = (value) => typeof value === 'boolean';
const name = text(256);
const objectId: Field = (value) =>
  typeof value === 'string' && /^[A-Za-z0-9+/_=-]{16,128}$/.test(value);
const counter = whole(0, Number.MAX_SAFE_INTEGER);

function isRecord(value: unknown): value is Params {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const changes: Field = (value) => {
  if (!isRecord(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length > 0 &&
    entries.length <= 8 &&
    entries.every(
      ([key, item]) =>
        /^[a-z_]{1,40}$/.test(key) &&
        (typeof item === 'boolean' ||
          (typeof item === 'number' && Number.isFinite(item)) ||
          (typeof item === 'string' && item.length <= 256)),
    )
  );
};

/** Validates renderer calls and attaches paths the user picked. */
export function createQuantlinksRpc(host: QuantlinksHost) {
  const ref: Spec = { fields: { id: name } };
  const object = { objectId, mailbox: name };
  const preset: Spec = { fields: { preset: oneOf(QUANTLINKS_PRESETS), mailbox: optional(name) } };
  const opens =
    (key: string, kind: 'file' | 'directory' = 'file') =>
    async (params: Params) => {
      const path = await host.openPath(kind);
      return path === null ? null : { ...params, [key]: path };
    };

  const specs: Record<QuantlinksMethod, Spec> = {
    status: {},
    connect: {},
    preset,
    pairLocal: { choose: opens('nodeStateDir', 'directory') },
    pairRemote: { choose: opens('path') },
    pairPoll: {},
    pairCancel: {},
    listResources: { fields: { kind: oneOf(QUANTLINKS_RESOURCE_KINDS) } },
    applyChange: { fields: { resource: name, revision: counter, set: changes } },
    operations: {},
    cancelOperation: ref,
    requestPreset: preset,
    adoptGrant: ref,
    enrollRequest: {
      fields: { deviceId: text(64), save: optional(flag) },
      choose: async ({ deviceId, save }) => {
        if (save !== true) return { deviceId };
        const path = await host.savePath('mesh-client-device-request.json');
        return path === null ? null : { deviceId, path };
      },
    },
    enrollCheck: { fields: { target: name } },
    enrollImport: { choose: opens('path') },
    forgetIdentity: {},
    listObjects: { fields: { mailbox: name } },
    inspect: { fields: object },
    download: {
      fields: object,
      choose: async (params) => {
        // The suggested name comes from authenticated metadata, cleaned by the sidecar.
        const info = await host.call('inspect', params);
        if (!info.ok) return fail(info);
        const suggested =
          isRecord(info.value) && typeof info.value.filename === 'string'
            ? info.value.filename
            : 'quantlinks-object';
        const destination = await host.savePath(suggested);
        return destination === null ? null : { ...params, destination };
      },
    },
    resolve: { fields: { target: name } },
    send: { fields: { target: name, identity: name }, choose: opens('path') },
    sendToService: {
      method: 'send',
      fields: { node: optional(name) },
      choose: async (params) => {
        const chosen = await opens('service')(params);
        return chosen === null ? null : opens('path')(chosen);
      },
    },
    delivery: { fields: { node: name, objectId } },
    transfers: {},
    pauseTransfer: ref,
    resumeTransfer: ref,
    discardTransfer: ref,
    endpoints: {},
    probePath: { fields: { service: name, node: optional(name) } },
    mediaOpen: { fields: object },
    mediaRead: {
      fields: { handle: counter, offset: counter, length: whole(1, QUANTLINKS_MAX_RANGE) },
      convert: ({ offset, data, fetched }) => ({
        offset,
        fetched,
        bytes: new Uint8Array(Buffer.from(typeof data === 'string' ? data : '', 'base64')),
      }),
    },
    mediaClose: { fields: { handle: counter } },
  };

  let choosing = false;
  let failure: QuantlinksResult<unknown> = DISMISSED;
  const fail = (result: QuantlinksResult<unknown>) => {
    failure = result;
    return null;
  };
  return async (method: unknown, raw: unknown): Promise<QuantlinksResult<unknown>> => {
    if (typeof method !== 'string' || !Object.hasOwn(specs, method) || !isRecord(raw)) {
      return { ok: false, code: 'invalid' };
    }
    const spec = specs[method as QuantlinksMethod];
    const fields = spec.fields ?? {};
    let params: Params = {};
    if (Object.keys(raw).some((key) => !Object.hasOwn(fields, key))) {
      return { ok: false, code: 'invalid' };
    }
    for (const [key, valid] of Object.entries(fields)) {
      const value = Object.hasOwn(raw, key) ? raw[key] : undefined;
      if (!valid(value)) return { ok: false, code: 'invalid' };
      if (value !== undefined) params[key] = value;
    }
    if (spec.choose) {
      if (choosing) return { ok: false, code: 'busy' };
      choosing = true;
      failure = DISMISSED;
      try {
        const chosen = await spec.choose(params);
        if (chosen === null) return failure;
        params = chosen;
      } finally {
        choosing = false;
      }
    }
    const result = await host.call(spec.method ?? method, params);
    if (result.ok && spec.convert && isRecord(result.value)) {
      return { ok: true, value: spec.convert(result.value) };
    }
    return result;
  };
}
