import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  isValidMeshcoreDefaultFloodScopeName,
  normalizeMeshcoreDefaultFloodScopeName,
} from '@/renderer/lib/meshcoreDefaultFloodScope';

import { asAppTranslationKey } from '../lib/i18nKeys';
import { INPUT_BOX_CLASS, SELECT_BOX_CLASS } from './ui/formClasses';

export interface MeshcoreAdvertFloodScopeHandle {
  apply: () => Promise<void>;
}

export interface Props {
  disabled: boolean;
  isConnected: boolean;
  supported: boolean;
  /** Persisted radio default scope name (plain form), or null when unscoped. */
  currentScopeName?: string | null;
  /** False when the radio scope was not verified (unread/read failed). */
  currentScopeKnown?: boolean;
  /** Existing saved region presets (stored with `#`); displayed here as plain names. */
  savedPresets: readonly string[];
  onApplyFloodScope: (name: string) => Promise<void>;
  /** When true, omit card chrome and standalone Apply; parent ConfigSection owns apply. */
  embedded?: boolean;
}

export const MeshcoreAdvertFloodScopeSection = forwardRef<MeshcoreAdvertFloodScopeHandle, Props>(
  function MeshcoreAdvertFloodScopeSection(
    {
      disabled,
      isConnected,
      supported,
      currentScopeName = null,
      currentScopeKnown = true,
      savedPresets,
      onApplyFloodScope,
      embedded = false,
    },
    ref,
  ) {
    const { t } = useTranslation();
    const plainPresets = useMemo(() => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const tag of savedPresets) {
        const name = normalizeMeshcoreDefaultFloodScopeName(tag);
        if (!isValidMeshcoreDefaultFloodScopeName(name) || seen.has(name)) continue;
        seen.add(name);
        out.push(name);
      }
      return out;
    }, [savedPresets]);
    const currentPlain = currentScopeKnown
      ? normalizeMeshcoreDefaultFloodScopeName(currentScopeName ?? '')
      : '';
    const currentPlainValid =
      currentScopeKnown &&
      currentPlain !== '' &&
      isValidMeshcoreDefaultFloodScopeName(currentPlain);
    const [mode, setMode] = useState<'unknown' | 'none' | 'saved' | 'custom'>(() => {
      if (!currentScopeKnown) return 'unknown';
      if (!currentPlainValid) return 'none';
      return plainPresets.includes(currentPlain) ? 'saved' : 'custom';
    });
    const [selectedSaved, setSelectedSaved] = useState(
      plainPresets.includes(currentPlain) ? currentPlain : (plainPresets[0] ?? ''),
    );
    const [customName, setCustomName] = useState(
      currentPlainValid && !plainPresets.includes(currentPlain) ? currentPlain : '',
    );
    const [applying, setApplying] = useState(false);
    const [status, setStatus] = useState<string | null>(null);

    useEffect(() => {
      if (!currentScopeKnown) {
        setMode('unknown');
        return;
      }
      if (!currentPlainValid) {
        setMode('none');
        return;
      }
      if (plainPresets.includes(currentPlain)) {
        setMode('saved');
        setSelectedSaved(currentPlain);
      } else {
        setMode('custom');
        setCustomName(currentPlain);
      }
    }, [currentPlain, currentPlainValid, currentScopeKnown, plainPresets]);

    useEffect(() => {
      if (mode !== 'saved') return;
      if (plainPresets.length === 0) {
        setMode('none');
        setSelectedSaved('');
        return;
      }
      if (!plainPresets.includes(selectedSaved)) {
        setSelectedSaved(plainPresets[0] ?? '');
      }
    }, [mode, plainPresets, selectedSaved]);

    const resolveName = useCallback((): string => {
      if (mode === 'unknown') return '';
      if (mode === 'none') return '';
      if (mode === 'saved') return selectedSaved;
      return normalizeMeshcoreDefaultFloodScopeName(customName);
    }, [customName, mode, selectedSaved]);

    const handleApply = useCallback(async () => {
      if (applying) return;
      if (!supported) {
        throw new Error(t(asAppTranslationKey('radioPanel.advertFloodScopeUnsupported')));
      }
      if (!isConnected) return;
      if (mode === 'unknown') {
        const message = t(asAppTranslationKey('radioPanel.advertFloodScopeSelectMode'));
        setStatus(message);
        throw new Error(message);
      }
      const name = resolveName();
      if (mode === 'custom' && name && !isValidMeshcoreDefaultFloodScopeName(name)) {
        const message = t(asAppTranslationKey('radioPanel.advertFloodScopeInvalidName'));
        setStatus(message);
        throw new Error(message);
      }
      setApplying(true);
      setStatus(null);
      try {
        await onApplyFloodScope(name);
        setStatus(t(asAppTranslationKey('radioPanel.advertFloodScopeApplySuccess')));
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        console.warn('mcL1662 [MeshcoreAdvertFloodScopeSection] apply failed ' + message);
        setStatus(t(asAppTranslationKey('radioPanel.advertFloodScopeApplyFailed'), { message }));
        throw e;
      } finally {
        setApplying(false);
      }
    }, [applying, isConnected, mode, onApplyFloodScope, resolveName, supported, t]);

    useImperativeHandle(ref, () => ({ apply: handleApply }), [handleApply]);

    if (!supported) {
      return (
        <p className="text-muted text-xs">
          {t(asAppTranslationKey('radioPanel.advertFloodScopeUnsupported'))}
        </p>
      );
    }

    const fields = (
      <>
        <p className="text-muted text-xs">
          {t(asAppTranslationKey('radioPanel.advertFloodScopeHelp'))}
        </p>
        <p className="text-muted text-xs">
          {t(asAppTranslationKey('radioPanel.advertFloodScopeCurrent'), {
            scope: !currentScopeKnown
              ? t(asAppTranslationKey('radioPanel.advertFloodScopeUnknown'))
              : currentPlainValid
                ? currentPlain
                : t(asAppTranslationKey('radioPanel.advertFloodScopeNone')),
          })}
        </p>
        <fieldset className="space-y-2" disabled={disabled || applying}>
          <legend className="sr-only">
            {t(asAppTranslationKey('radioPanel.advertFloodScopeTitle'))}
          </legend>
          <label className="text-ink-300 flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="advert-flood-scope-mode"
              checked={mode === 'none'}
              onChange={() => {
                setMode('none');
              }}
              disabled={disabled || applying}
            />
            {t(asAppTranslationKey('radioPanel.advertFloodScopeNone'))}
          </label>
          <label className="text-ink-300 flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="advert-flood-scope-mode"
              checked={mode === 'saved'}
              onChange={() => {
                setMode('saved');
                if (!selectedSaved && plainPresets[0]) {
                  setSelectedSaved(plainPresets[0]);
                }
              }}
              disabled={disabled || applying || plainPresets.length === 0}
            />
            {t(asAppTranslationKey('radioPanel.advertFloodScopeSaved'))}
          </label>
          {mode === 'saved' && (
            <div className="ml-6 space-y-2">
              {plainPresets.length === 0 ? (
                <p className="text-muted text-xs">
                  {t(asAppTranslationKey('radioPanel.advertFloodScopeSavedEmpty'))}
                </p>
              ) : (
                <select
                  value={selectedSaved}
                  onChange={(e) => {
                    setSelectedSaved(e.target.value);
                  }}
                  disabled={disabled || applying}
                  className={`${SELECT_BOX_CLASS} w-full max-w-xs`}
                  aria-label={t(asAppTranslationKey('radioPanel.advertFloodScopeSavedSelect'))}
                >
                  {plainPresets.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
          <label className="text-ink-300 flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="advert-flood-scope-mode"
              checked={mode === 'custom'}
              onChange={() => {
                setMode('custom');
              }}
              disabled={disabled || applying}
            />
            {t(asAppTranslationKey('radioPanel.advertFloodScopeCustom'))}
          </label>
          {mode === 'custom' && (
            <input
              type="text"
              value={customName}
              onChange={(e) => {
                setCustomName(e.target.value);
                setStatus(null);
              }}
              placeholder={t(asAppTranslationKey('radioPanel.advertFloodScopeCustomPlaceholder'))}
              disabled={disabled || applying}
              className={`${INPUT_BOX_CLASS} ml-6 w-full max-w-xs`}
              aria-label={t(asAppTranslationKey('radioPanel.advertFloodScopeCustom'))}
            />
          )}
        </fieldset>
        {!embedded && status && <p className="text-ink-400 text-xs">{status}</p>}
      </>
    );

    if (embedded) return fields;

    return (
      <div className="border-ink-700 bg-ink-800/40 space-y-3 rounded-lg border p-4">
        <div className="flex items-center gap-2">
          <h4 className="text-ink-200 text-sm font-medium">
            {t(asAppTranslationKey('radioPanel.advertFloodScopeTitle'))}
          </h4>
        </div>
        {fields}
        <button
          type="button"
          onClick={() => {
            void handleApply().catch((e: unknown) => {
              console.debug('[renderer/components/MeshcoreAdvertFloodScopeSection] catch:', e);
            });
          }}
          disabled={disabled || !isConnected || applying || mode === 'unknown'}
          className="bg-brand-green/20 text-brand-green border-brand-green/30 hover:bg-brand-green/30 rounded border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-40"
          aria-label={t(asAppTranslationKey('radioPanel.advertFloodScopeApply'))}
        >
          {applying
            ? t(asAppTranslationKey('common.saving'))
            : t(asAppTranslationKey('radioPanel.advertFloodScopeApply'))}
        </button>
      </div>
    );
  },
);
