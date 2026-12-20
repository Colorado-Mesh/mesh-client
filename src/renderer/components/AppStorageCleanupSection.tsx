import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  type AppDataCleanupCategoryId,
  type AppDataCleanupCategorySummary,
  type AppDataCleanupSummary,
} from '@/shared/appDataCleanup';

import { asAppTranslationKey } from '../lib/i18nKeys';
import { ConfirmModal } from './ConfirmModal';
import { useToast } from './Toast';
import { SettingsCollapsible } from './ui/SettingsSection';

const WARNING_BUTTON_CLASS =
  'inline-flex shrink-0 items-center justify-center rounded-control border border-orange-400/45 bg-transparent px-3.5 py-2 text-body font-medium whitespace-nowrap text-orange-300 transition-colors hover:bg-orange-400/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-green disabled:cursor-not-allowed disabled:opacity-50';

const CATEGORY_KEYS: Record<AppDataCleanupCategoryId, { label: string; desc: string }> = {
  heapSnapshots: {
    label: 'storageCleanup.categories.heapSnapshots.label',
    desc: 'storageCleanup.categories.heapSnapshots.desc',
  },
  oldAppLogs: {
    label: 'storageCleanup.categories.oldAppLogs.label',
    desc: 'storageCleanup.categories.oldAppLogs.desc',
  },
  crashDumps: {
    label: 'storageCleanup.categories.crashDumps.label',
    desc: 'storageCleanup.categories.crashDumps.desc',
  },
  elevationCache: {
    label: 'storageCleanup.categories.elevationCache.label',
    desc: 'storageCleanup.categories.elevationCache.desc',
  },
  browserCaches: {
    label: 'storageCleanup.categories.browserCaches.label',
    desc: 'storageCleanup.categories.browserCaches.desc',
  },
  legacyDbBackups: {
    label: 'storageCleanup.categories.legacyDbBackups.label',
    desc: 'storageCleanup.categories.legacyDbBackups.desc',
  },
  reticulumLegacyQuarantine: {
    label: 'storageCleanup.categories.reticulumLegacyQuarantine.label',
    desc: 'storageCleanup.categories.reticulumLegacyQuarantine.desc',
  },
  retiredAiModels: {
    label: 'storageCleanup.categories.retiredAiModels.label',
    desc: 'storageCleanup.categories.retiredAiModels.desc',
  },
  staleAiHelper: {
    label: 'storageCleanup.categories.staleAiHelper.label',
    desc: 'storageCleanup.categories.staleAiHelper.desc',
  },
  mecpAuditLog: {
    label: 'storageCleanup.categories.mecpAuditLog.label',
    desc: 'storageCleanup.categories.mecpAuditLog.desc',
  },
  rrcHubAuditLog: {
    label: 'storageCleanup.categories.rrcHubAuditLog.label',
    desc: 'storageCleanup.categories.rrcHubAuditLog.desc',
  },
};

export function AppStorageCleanupSection() {
  const { t, i18n } = useTranslation();
  const { addToast } = useToast();
  const [summary, setSummary] = useState<AppDataCleanupSummary | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<AppDataCleanupCategoryId>>(new Set());
  const [loading, setLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const scanRequestRef = useRef(0);

  const formatSize = useCallback(
    (bytes: number) =>
      new Intl.NumberFormat(i18n.resolvedLanguage, {
        style: 'unit',
        unit: 'megabyte',
        maximumFractionDigits: 1,
      }).format(bytes / 1_000_000),
    [i18n.resolvedLanguage],
  );

  const loadSummary = useCallback(async (): Promise<void> => {
    const requestId = scanRequestRef.current + 1;
    scanRequestRef.current = requestId;
    setLoading(true);
    setLoadError(false);
    try {
      const next = await window.electronAPI.appData.cleanupSummary();
      if (requestId !== scanRequestRef.current) return;
      setSummary(next);
      setSelected(
        new Set(
          next.categories
            .map((category) => category.id)
            .filter((id) => id !== 'mecpAuditLog' && id !== 'rrcHubAuditLog'),
        ),
      );
    } catch (err: unknown) {
      if (requestId !== scanRequestRef.current) return;
      console.debug('[AppStorageCleanupSection] cleanup summary failed ' + errLikeToLogString(err));
      setSummary(null);
      setSelected(new Set());
      setLoadError(true);
    } finally {
      if (requestId === scanRequestRef.current) setLoading(false);
    }
  }, []);

  const categories = useMemo(() => summary?.categories ?? [], [summary]);
  const selectedCategories = useMemo(
    () => categories.filter((category) => selected.has(category.id)),
    [categories, selected],
  );
  const selectedBytes = selectedCategories.reduce((sum, category) => sum + category.bytes, 0);
  const totalBytes = categories.reduce((sum, category) => sum + category.bytes, 0);

  const toggleCategory = (id: AppDataCleanupCategoryId, checked: boolean): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const handleConfirm = async (): Promise<void> => {
    if (selectedCategories.length === 0) {
      setConfirmOpen(false);
      return;
    }
    const ids = selectedCategories.map((category) => category.id);
    setCleaning(true);
    try {
      const result = await window.electronAPI.appData.cleanup(ids);
      const failedCount = result.categories.reduce(
        (sum, category) => sum + category.failedCount,
        0,
      );
      if (failedCount > 0) {
        addToast(
          t('storageCleanup.partial', {
            size: formatSize(result.totalBytesFreed),
            count: failedCount,
          }),
          'warning',
        );
      } else {
        addToast(t('storageCleanup.done', { size: formatSize(result.totalBytesFreed) }), 'success');
      }
      setConfirmOpen(false);
      await loadSummary();
    } catch (err: unknown) {
      console.debug('[AppStorageCleanupSection] cleanup failed ' + errLikeToLogString(err));
      addToast(t('storageCleanup.failed'), 'error');
      setConfirmOpen(false);
    } finally {
      setCleaning(false);
    }
  };

  const confirmMessage = useMemo(() => {
    if (selectedCategories.length === 0) return '';
    const names = selectedCategories
      .map((category) => t(asAppTranslationKey(CATEGORY_KEYS[category.id].label)))
      .join(', ');
    const base = t('storageCleanup.confirmMessage', {
      size: formatSize(selectedBytes),
      count: selectedCategories.length,
      names,
    });
    if (selected.has('mecpAuditLog') && selected.has('rrcHubAuditLog')) {
      return `${base} ${t('storageCleanup.mecpConfirmWarning')} ${t('storageCleanup.rrcHubAuditConfirmWarning')}`;
    }
    if (selected.has('mecpAuditLog')) {
      return `${base} ${t('storageCleanup.mecpConfirmWarning')}`;
    }
    if (selected.has('rrcHubAuditLog')) {
      return `${base} ${t('storageCleanup.rrcHubAuditConfirmWarning')}`;
    }
    return base;
  }, [formatSize, selected, selectedBytes, selectedCategories, t]);

  const renderCategoryRow = (category: AppDataCleanupCategorySummary): React.JSX.Element => {
    const label = t(asAppTranslationKey(CATEGORY_KEYS[category.id].label));
    const checkboxId = `storage-cleanup-${category.id}`;
    const isMecp = category.id === 'mecpAuditLog';
    return (
      <div
        key={category.id}
        className={`flex items-start gap-3 ${isMecp ? 'rounded-card border border-orange-800/60 bg-orange-950/20 p-2.5' : ''}`}
      >
        <input
          type="checkbox"
          id={checkboxId}
          checked={selected.has(category.id)}
          onChange={(event) => {
            toggleCategory(category.id, event.target.checked);
          }}
          aria-label={t('storageCleanup.includeAria', { label })}
          className="mt-0.5 accent-orange-400"
        />
        <label htmlFor={checkboxId} className="min-w-0 flex-1 cursor-pointer">
          <span className="flex flex-wrap items-baseline justify-between gap-2">
            <span className={`text-sm font-medium ${isMecp ? 'text-orange-200' : 'text-ink-200'}`}>
              {label}
            </span>
            <span className="text-ink-300 text-xs tabular-nums">
              {t('storageCleanup.sizeAndCount', {
                size: formatSize(category.bytes),
                count: category.itemCount,
              })}
            </span>
          </span>
          <span className={`block text-xs ${isMecp ? 'text-orange-300' : 'text-muted'}`}>
            {t(asAppTranslationKey(CATEGORY_KEYS[category.id].desc))}
          </span>
        </label>
      </div>
    );
  };

  return (
    <>
      <SettingsCollapsible
        variant="warning"
        anchorId="app.storageCleanup.clean"
        title={t('storageCleanup.section')}
        description={t('storageCleanup.description')}
        onToggle={(open) => {
          if (open) void loadSummary();
        }}
      >
        <p className="text-xs text-orange-300/90">{t('storageCleanup.intro')}</p>
        {loading ? (
          <p role="status" className="text-muted text-xs">
            {t('storageCleanup.scanning')}
          </p>
        ) : loadError ? (
          <p role="alert" className="text-xs text-orange-300">
            {t('storageCleanup.loadFailed')}
          </p>
        ) : summary == null ? (
          <p className="text-muted text-xs">{t('storageCleanup.openHint')}</p>
        ) : categories.length === 0 ? (
          <p role="status" className="text-muted text-xs">
            {t('storageCleanup.empty')}
          </p>
        ) : (
          <>
            <p className="text-ink-200 text-xs" role="status">
              {t('storageCleanup.summary', {
                selected: formatSize(selectedBytes),
                total: formatSize(totalBytes),
              })}
            </p>
            <div className="space-y-3">{categories.map(renderCategoryRow)}</div>
            <button
              type="button"
              aria-label={t('storageCleanup.cleanSelected')}
              disabled={selectedCategories.length === 0 || cleaning}
              onClick={() => {
                setConfirmOpen(true);
              }}
              className={WARNING_BUTTON_CLASS}
            >
              {cleaning ? t('storageCleanup.cleaning') : t('storageCleanup.cleanSelected')}
            </button>
          </>
        )}
      </SettingsCollapsible>
      {confirmOpen && (
        <ConfirmModal
          title={t('storageCleanup.confirmTitle')}
          message={confirmMessage}
          confirmLabel={t('storageCleanup.confirmButton')}
          danger
          confirmDisabled={cleaning}
          onConfirm={() => {
            void handleConfirm();
          }}
          onCancel={() => {
            if (cleaning) return;
            setConfirmOpen(false);
          }}
        />
      )}
    </>
  );
}
