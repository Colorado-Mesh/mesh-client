import { Trash2 } from 'lucide-react-motion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  generateRngitRules,
  isValidRngitIdentityHash,
  parseRngitRules,
  type RngitPermissionModel,
  type RngitPermKey,
} from '@/renderer/lib/rngit/rngitPermissions';

import { asAppTranslationKey } from '../../lib/i18nKeys';
import { chipClass, INPUT_CLASS } from '../ui/formClasses';

const BTN =
  'border-ink-600 text-ink-200 hover:bg-ink-700 rounded border px-2.5 py-1 text-xs disabled:opacity-50';
const PANEL = 'border-ink-700 bg-ink-850 rounded-lg border p-3';

export interface RngitPermissionsEditorProps {
  value: string;
  onChange: (next: string) => void;
  /** Group-level rules (including node defaults) allow the create permission. */
  allowCreate?: boolean;
  /** True when editing a repository inside a group that currently grants public read. */
  groupPublicRead?: boolean;
  /** Node default rules use slightly different preset wording. */
  isHostDefaults?: boolean;
  currentIdentityHash?: string | null;
}

const IDENTITY_PERMS: RngitPermKey[] = [
  'read',
  'write',
  'release',
  'issues',
  'proposals',
  'create',
];

export function RngitPermissionsEditor({
  value,
  onChange,
  allowCreate = false,
  groupPublicRead = false,
  isHostDefaults = false,
  currentIdentityHash = null,
}: Readonly<RngitPermissionsEditorProps>) {
  const { t } = useTranslation();
  const parsed = useMemo(() => parseRngitRules(value), [value]);
  const [identities, setIdentities] = useState(parsed.identities);
  const lastEmittedRef = useRef<string | null>(null);
  useEffect(() => {
    if (lastEmittedRef.current === value) {
      lastEmittedRef.current = null;
      return;
    }
    lastEmittedRef.current = null;
    setIdentities(parseRngitRules(value).identities);
  }, [value]);
  const model = useMemo<RngitPermissionModel>(
    () => ({ ...parsed, identities }),
    [parsed, identities],
  );
  const canonical = useMemo(
    () => generateRngitRules(model, { groupPublicRead, allowCreate }),
    [model, groupPublicRead, allowCreate],
  );
  const [hashInput, setHashInput] = useState('');
  const [hashError, setHashError] = useState<string | null>(null);

  const emit = (next: RngitPermissionModel) => {
    const serialized = generateRngitRules(next, { groupPublicRead, allowCreate });
    lastEmittedRef.current = serialized;
    setIdentities(next.identities);
    onChange(serialized);
  };

  const clearAll = () => {
    lastEmittedRef.current = '';
    setIdentities([]);
    onChange('');
  };

  const setReadMode = (readMode: RngitPermissionModel['readMode']) => {
    emit({
      ...model,
      readMode,
      identities: model.identities.map((identity) => ({
        ...identity,
        perms:
          readMode === 'public'
            ? identity.perms.filter((p) => p !== 'read' || identity.perms.includes('admin'))
            : identity.perms,
      })),
    });
  };

  const addIdentity = (raw: string, defaultRead: boolean) => {
    const clean = raw.trim().toLowerCase();
    if (!isValidRngitIdentityHash(clean)) {
      setHashError(t('rngitPermissions.invalidHash'));
      return false;
    }
    if (model.identities.some((identity) => identity.hash === clean)) {
      setHashError(t('rngitPermissions.alreadyAdded'));
      return false;
    }
    emit({
      ...model,
      identities: [
        ...model.identities,
        { hash: clean, perms: defaultRead && model.readMode === 'restricted' ? ['read'] : [] },
      ],
    });
    setHashError(null);
    return true;
  };

  const removeIdentity = (target: string) => {
    emit({
      ...model,
      identities: model.identities.filter((identity) => identity.hash.localeCompare(target) !== 0),
    });
  };

  const togglePerm = (target: string, perm: RngitPermKey) => {
    emit({
      ...model,
      identities: model.identities.map((identity) => {
        if (identity.hash.localeCompare(target) !== 0) return identity;
        if (perm === 'admin') {
          return {
            ...identity,
            perms: identity.perms.includes('admin') ? [] : ['admin'],
          };
        }
        if (identity.perms.includes('admin')) return identity;
        return {
          ...identity,
          perms: identity.perms.includes(perm)
            ? identity.perms.filter((p) => p !== perm)
            : [...identity.perms, perm],
        };
      }),
    });
  };

  const makeCurrentAdmin = () => {
    if (!currentIdentityHash || !isValidRngitIdentityHash(currentIdentityHash)) return;
    const clean = currentIdentityHash.trim().toLowerCase();
    const exists = model.identities.some((identity) => identity.hash === clean);
    emit({
      ...model,
      identities: exists
        ? model.identities.map((identity) =>
            identity.hash === clean ? { ...identity, perms: ['admin'] } : identity,
          )
        : [...model.identities, { hash: clean, perms: ['admin'] }],
    });
  };

  const currentIdentityValid =
    currentIdentityHash != null && isValidRngitIdentityHash(currentIdentityHash);
  const currentIsAdmin =
    currentIdentityValid &&
    model.identities.some(
      (identity) =>
        identity.hash === currentIdentityHash?.toLowerCase() && identity.perms.includes('admin'),
    );
  const hasRestrictedReader = model.identities.some(
    (identity) => identity.perms.includes('admin') || identity.perms.includes('read'),
  );
  const groupOverrideWarning =
    groupPublicRead && model.readMode === 'restricted' && !hasRestrictedReader;

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <p className="text-ink-200 text-xs font-semibold">
          {t('rngitPermissions.readAccessTitle')}
        </p>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            aria-pressed={model.readMode === 'public'}
            className={`rounded border px-2.5 py-1 text-xs ${
              model.readMode === 'public'
                ? 'border-brand-green/35 bg-brand-green/12 text-bright-green'
                : BTN
            }`}
            onClick={() => {
              setReadMode('public');
            }}
          >
            {t('rngitPermissions.readPublic')}
          </button>
          <button
            type="button"
            aria-pressed={model.readMode === 'restricted'}
            className={`rounded border px-2.5 py-1 text-xs ${
              model.readMode === 'restricted'
                ? 'border-brand-green/35 bg-brand-green/12 text-bright-green'
                : BTN
            }`}
            onClick={() => {
              setReadMode('restricted');
            }}
          >
            {isHostDefaults
              ? t('rngitPermissions.readDenyDefault')
              : t('rngitPermissions.readRestricted')}
          </button>
          <button
            type="button"
            aria-pressed={model.readMode === 'blocked'}
            className={`rounded border px-2.5 py-1 text-xs ${
              model.readMode === 'blocked'
                ? 'border-brand-green/35 bg-brand-green/12 text-bright-green'
                : BTN
            }`}
            onClick={() => {
              setReadMode('blocked');
            }}
          >
            {t('rngitPermissions.readBlocked')}
          </button>
          {isHostDefaults ? (
            <button type="button" className={BTN} onClick={clearAll}>
              {t('rngitPermissions.clearAll')}
            </button>
          ) : null}
        </div>
        <p className="text-muted text-xs">
          {model.readMode === 'public'
            ? t('rngitPermissions.readHintPublic')
            : model.readMode === 'blocked'
              ? t('rngitPermissions.readHintBlocked')
              : t('rngitPermissions.readHintRestricted')}
        </p>
        {groupOverrideWarning ? (
          <p role="status" className="text-xs text-orange-200">
            {t('rngitPermissions.groupPublicOverrideWarning')}
          </p>
        ) : null}
      </div>

      <div className="space-y-1">
        <p className="text-ink-200 text-xs font-semibold">
          {t('rngitPermissions.identitiesTitle')}
        </p>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            className={BTN}
            disabled={!currentIdentityValid}
            onClick={() => {
              if (currentIdentityValid && currentIdentityHash) {
                if (addIdentity(currentIdentityHash, false)) {
                  setHashInput('');
                }
              }
            }}
          >
            {t('rngitPermissions.addCurrent')}
          </button>
          <button
            type="button"
            className={BTN}
            disabled={!currentIdentityValid || currentIsAdmin}
            onClick={makeCurrentAdmin}
          >
            {currentIsAdmin
              ? t('rngitPermissions.currentIsAdmin')
              : t('rngitPermissions.makeCurrentAdmin')}
          </button>
        </div>
        <div className="flex flex-wrap gap-1">
          <input
            className={`${INPUT_CLASS} min-w-56 flex-1 font-mono`}
            aria-label={t('rngitPermissions.hashAria')}
            placeholder={t('rngitPermissions.hashPlaceholder')}
            value={hashInput}
            onChange={(e) => {
              setHashInput(e.target.value);
              setHashError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (addIdentity(hashInput, true)) setHashInput('');
              }
            }}
          />
          <button
            type="button"
            className={BTN}
            disabled={!hashInput.trim()}
            onClick={() => {
              if (addIdentity(hashInput, true)) setHashInput('');
            }}
          >
            {t('rngitPermissions.addIdentity')}
          </button>
        </div>
        {hashError ? (
          <p role="alert" className="text-xs text-red-300">
            {hashError}
          </p>
        ) : null}

        {model.identities.length === 0 ? (
          <p className="text-muted text-xs">{t('rngitPermissions.noIdentities')}</p>
        ) : (
          <ul className="space-y-2">
            {model.identities.map((identity) => {
              const isAdmin = identity.perms.includes('admin');
              const isCurrent = identity.hash === currentIdentityHash?.toLowerCase();
              return (
                <li key={identity.hash} className={`${PANEL} space-y-2`}>
                  <div className="flex items-center gap-2">
                    <span className="text-ink-100 min-w-0 flex-1 font-mono text-xs break-all">
                      {identity.hash}
                      {isCurrent ? (
                        <span className="text-bright-green"> {t('rngitPermissions.you')}</span>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      className={BTN}
                      aria-label={t('rngitPermissions.removeIdentityAria', {
                        hash: identity.hash,
                      })}
                      onClick={() => {
                        removeIdentity(identity.hash);
                      }}
                    >
                      <Trash2 size={12} aria-hidden />
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {isAdmin ? (
                      <span className="text-2xs border-brand-green/35 bg-brand-green/12 text-bright-green rounded-badge border px-2 py-0.5 font-medium">
                        {t('rngitPermissions.fullAdmin')}
                      </span>
                    ) : (
                      IDENTITY_PERMS.filter(
                        (perm) =>
                          (perm !== 'create' || allowCreate) &&
                          (perm !== 'read' || model.readMode === 'restricted'),
                      ).map((perm) => {
                        const active = identity.perms.includes(perm);
                        return (
                          <button
                            key={perm}
                            type="button"
                            aria-pressed={active}
                            className={chipClass(active, 'sm')}
                            onClick={() => {
                              togglePerm(identity.hash, perm);
                            }}
                          >
                            {t(asAppTranslationKey(`rngitPermissions.perm.${perm}`))}
                          </button>
                        );
                      })
                    )}
                    <button
                      type="button"
                      aria-pressed={isAdmin}
                      className={chipClass(isAdmin, 'sm')}
                      onClick={() => {
                        togglePerm(identity.hash, 'admin');
                      }}
                    >
                      {t('rngitPermissions.permission.admin')}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="space-y-1">
        <p className="text-ink-200 text-xs font-semibold">{t('rngitPermissions.previewTitle')}</p>
        <pre
          aria-label={t('rngitPermissions.previewAria')}
          className="bg-deep-black text-ink-200 overflow-x-auto rounded p-2 font-mono text-xs select-all"
        >
          {canonical || t('rngitPermissions.previewEmpty')}
        </pre>
        <p className="text-muted text-xs">{t('rngitPermissions.previewHint')}</p>
      </div>
    </div>
  );
}
