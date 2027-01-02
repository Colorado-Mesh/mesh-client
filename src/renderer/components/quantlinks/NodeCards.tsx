// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { AppTranslationKey } from '@/renderer/lib/i18nKeys';
import {
  quantlinks,
  quantlinksAllows,
  quantlinksCall,
  quantlinksLabel,
} from '@/renderer/lib/quantlinksClient';
import { QUANTLINKS_APPROVAL_POLL_MS } from '@/renderer/lib/timeConstants';
import {
  QUANTLINKS_RESOURCE_KINDS,
  type QuantlinksGrant,
  type QuantlinksOperation,
  type QuantlinksResource,
  type QuantlinksResourceKind,
  type QuantlinksStatus,
} from '@/shared/quantlinks-types';

import { FIELD_LABEL_CLASS, SELECT_BOX_SM_CLASS } from '../ui/formClasses';
import {
  Action,
  Card,
  ErrorNotice,
  Field,
  ITEM,
  MUTED,
  Notice,
  type OnRefused,
  ROW,
  useAction,
} from './common';

const KINDS = ['change', 'enrollment', 'grant', 'invitation'];
const STAGES = ['pending', 'applied', 'denied', 'cancelled', 'expired', 'failed'];

const ACCESS: Record<
  QuantlinksResourceKind,
  { label: AppTranslationKey; read: string; write?: string; fields: string[] }
> = {
  node: { label: 'quantlinks.resources.node', read: 'network-observe', fields: [] },
  interface: {
    label: 'quantlinks.resources.interface',
    read: 'interface-read',
    write: 'interface-configure',
    fields: ['mtu'],
  },
  radio: {
    label: 'quantlinks.resources.radio',
    read: 'radio-read',
    write: 'radio-configure',
    fields: [
      'mtu',
      'tx_power_dbm',
      'frequency_hz',
      'bandwidth_khz',
      'spreading_factor',
      'coding_rate',
      'region_preset',
    ],
  },
  path: { label: 'quantlinks.resources.path', read: 'path-read', fields: [] },
};

export function ApprovalsCard({
  revision,
  onStatus,
  onRefused,
}: {
  /** Changes whenever a new request was submitted. */
  revision: number;
  onStatus: (status: QuantlinksStatus) => void;
  onRefused: OnRefused;
}) {
  const { t } = useTranslation();
  const { busy, error, run } = useAction(onRefused);
  const [operations, setOperations] = useState<QuantlinksOperation[]>([]);
  const waiting = operations.some((operation) => operation.stage === 'pending');

  useEffect(() => {
    let live = true;
    const load = () => {
      void quantlinksCall('operations', {}).then((result) => {
        if (live && result.ok) {
          setOperations(
            [...result.value.operations].sort((a, b) => b.expiresAt - a.expiresAt).slice(0, 10),
          );
        }
      });
    };
    load();
    const timer = waiting ? setInterval(load, QUANTLINKS_APPROVAL_POLL_MS) : undefined;
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [revision, waiting]);

  if (operations.length === 0) return null;
  return (
    <Card title={t('quantlinks.approvals.title')}>
      <ErrorNotice code={error} />
      {operations.map((operation) => (
        <div key={operation.id} className={`${ITEM} flex flex-wrap items-center gap-2`}>
          <span className="flex-1">
            {quantlinksLabel(t, 'kinds', KINDS, operation.operation)}{' '}
            <span className={MUTED}>{operation.resource}</span>
          </span>
          <span className={operation.stage === 'pending' ? 'text-orange-300' : 'text-ink-200'}>
            {quantlinksLabel(t, 'stages', STAGES, operation.stage)}
          </span>
          {operation.stage === 'pending' && (
            <Action
              label={t('quantlinks.approvals.cancelRequest')}
              disabled={busy}
              onClick={() => {
                run(async () => {
                  const next = await quantlinks('cancelOperation', { id: operation.id });
                  setOperations((all) => all.map((o) => (o.id === next.id ? next : o)));
                });
              }}
            />
          )}
          {operation.stage === 'applied' && operation.operation === 'grant' && (
            <Action
              variant="primary"
              label={t('quantlinks.approvals.adopt')}
              disabled={busy}
              onClick={() => {
                run(async () => {
                  onStatus(await quantlinks('adoptGrant', { id: operation.id }));
                });
              }}
            />
          )}
        </div>
      ))}
    </Card>
  );
}

function show(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function title(resource: QuantlinksResource): string {
  const name = resource.desired.name;
  return typeof name === 'string' && name ? name : resource.id;
}

type Change = Record<string, string | number | boolean>;

function ResourceRow({
  resource,
  access,
  editable,
  busy,
  onChange,
}: {
  resource: QuantlinksResource;
  access: (typeof ACCESS)[QuantlinksResourceKind];
  editable: boolean;
  busy: boolean;
  onChange: (set: Change) => void;
}) {
  const { t } = useTranslation();
  const fields = access.fields.filter((name) =>
    ['number', 'string'].includes(typeof resource.desired[name]),
  );
  const [field, setField] = useState(fields[0] ?? '');
  const [value, setValue] = useState<string | null>(null);
  const current = resource.desired[field];
  const numeric = typeof current === 'number';
  const draft = value ?? (current === undefined ? '' : show(current));
  const name = title(resource);
  const enabled = resource.desired.enabled;
  return (
    <div className={ITEM} data-testid="quantlinks-resource">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-ink-100 flex-1 font-medium">{name}</span>
        {editable && typeof enabled === 'boolean' && (
          <Action
            context={name}
            label={enabled ? t('quantlinks.resources.disable') : t('quantlinks.resources.enable')}
            disabled={busy}
            onClick={() => {
              onChange({ enabled: !enabled });
            }}
          />
        )}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 font-mono">
        {[...Object.entries(resource.desired), ...Object.entries(resource.observed)].map(
          ([key, item], index) => (
            <div key={`${String(index)}-${key}`} className="contents">
              <dt className="text-muted">{key}</dt>
              <dd className="break-all">{show(item)}</dd>
            </div>
          ),
        )}
      </dl>
      {editable && fields.length > 0 && (
        <details>
          <summary className="cursor-pointer">{t('quantlinks.resources.edit')}</summary>
          <div className={`${ROW} pt-2`}>
            <label className="flex flex-col gap-1">
              <span className={FIELD_LABEL_CLASS}>{t('quantlinks.resources.field')}</span>
              <select
                aria-label={t('quantlinks.resources.field')}
                className={SELECT_BOX_SM_CLASS}
                value={field}
                onChange={(event) => {
                  setField(event.target.value);
                  setValue(null);
                }}
              >
                {fields.map((option) => (
                  <option key={option}>{option}</option>
                ))}
              </select>
            </label>
            <Field
              type={numeric ? 'number' : 'text'}
              label={t('quantlinks.resources.value')}
              value={draft}
              onChange={setValue}
            />
            <Action
              context={name}
              label={t('quantlinks.resources.apply')}
              disabled={busy || !draft.trim() || draft === show(current)}
              onClick={() => {
                onChange({ [field]: numeric ? Number(draft) : draft.trim() });
              }}
            />
          </div>
        </details>
      )}
    </div>
  );
}

export function ResourcesCard({
  grant,
  onRequested,
  onRefused,
}: {
  grant: QuantlinksGrant;
  onRequested: () => void;
  onRefused: OnRefused;
}) {
  const { t } = useTranslation();
  const { busy, error, run } = useAction(onRefused);
  const [shown, setShown] = useState<{
    kind: QuantlinksResourceKind;
    list: QuantlinksResource[];
  } | null>(null);
  const [outcome, setOutcome] = useState<'applied' | 'waiting' | null>(null);
  const kinds = QUANTLINKS_RESOURCE_KINDS.filter((kind) =>
    quantlinksAllows(grant, ACCESS[kind].read),
  );
  if (kinds.length === 0) return null;
  const load = async (kind: QuantlinksResourceKind) => {
    setShown({ kind, list: (await quantlinks('listResources', { kind })).resources });
  };
  const access = shown ? ACCESS[shown.kind] : null;
  return (
    <Card title={t('quantlinks.resources.title')}>
      <div className={ROW}>
        {kinds.map((kind) => (
          <Action
            key={kind}
            pressed={shown?.kind === kind}
            label={t(ACCESS[kind].label)}
            disabled={busy}
            onClick={() => {
              setOutcome(null);
              run(() => load(kind));
            }}
          />
        ))}
      </div>
      <ErrorNotice code={error} />
      {outcome === 'applied' && <Notice tone="success">{t('quantlinks.resources.applied')}</Notice>}
      {outcome === 'waiting' && <Notice tone="warn">{t('quantlinks.approvals.waiting')}</Notice>}
      {shown?.list.length === 0 && <p className={MUTED}>{t('quantlinks.resources.empty')}</p>}
      {shown &&
        access &&
        shown.list.map((resource) => (
          <ResourceRow
            key={`${resource.id}@${String(resource.revision)}`}
            resource={resource}
            access={access}
            editable={access.write !== undefined && quantlinksAllows(grant, access.write)}
            busy={busy}
            onChange={(set) => {
              setOutcome(null);
              run(async () => {
                const result = await quantlinks('applyChange', {
                  resource: resource.id,
                  revision: resource.revision,
                  set,
                });
                setOutcome(result.applied ? 'applied' : 'waiting');
                if (result.applied) await load(shown.kind);
                else onRequested();
              });
            }}
          />
        ))}
    </Card>
  );
}
