import { Info, TriangleAlert } from 'lucide-react-motion';
import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useToast } from '@/renderer/components/Toast';
import {
  DIAGNOSTICS_CATEGORY_STYLES,
  DIAGNOSTICS_SEVERITY_HEADER,
  DIAGNOSTICS_SEVERITY_TEXT,
  reticulumMeshHealthBand,
} from '@/renderer/lib/diagnostics/diagnosticsPanelStyles';
import {
  isReticulumDiagnosticRow,
  RETICULUM_ANNOUNCE_BUS_PRESSURE_TIP_I18N_KEYS,
} from '@/renderer/lib/diagnostics/ReticulumDiagnosticEngine';
import { translateReticulumDiagnosticCause } from '@/renderer/lib/diagnostics/reticulumDiagnosticLabels';
import { useIconTrigger } from '@/renderer/lib/icons/iconMotionContext';
import {
  humanizeReticulumStackRestartError,
  restartReticulumStack,
  type RestartReticulumStackResult,
} from '@/renderer/lib/reticulum/restartReticulumStack';
import {
  repairReticulumConfig,
  type ReticulumConfigRepairKind,
} from '@/renderer/lib/reticulum/reticulumConfigAudit';
import type { DiagnosticRow, RfDiagnosticRow } from '@/renderer/lib/types';
import { useReticulumUiStore } from '@/renderer/stores/reticulumUiStore';

import { asAppTranslationKey } from '../lib/i18nKeys';
import { ReticulumSystemRnsExplainer } from './reticulum/ReticulumSystemRnsExplainer';

export interface ReticulumDiagnosticsSectionProps {
  rows: DiagnosticRow[];
  onNavigateToConnection?: () => void;
  onRefreshDiagnostics?: () => void;
}

function SeverityIcon({ severity }: { severity: string }) {
  const trigger = useIconTrigger();
  if (severity === 'info') {
    return <Info aria-hidden className="inline h-4 w-4" trigger={trigger} size={16} />;
  }
  return <TriangleAlert aria-hidden className="inline h-4 w-4" trigger={trigger} size={16} />;
}

function severityHeaderKey(severity: 'error' | 'warning' | 'info', count: number): string {
  if (severity === 'info') {
    return count === 1
      ? 'diagnosticsPanel.severityNotes_one'
      : 'diagnosticsPanel.severityNotes_other';
  }
  if (severity === 'warning') {
    return count === 1
      ? 'diagnosticsPanel.severityWarnings_one'
      : 'diagnosticsPanel.severityWarnings_other';
  }
  return count === 1
    ? 'diagnosticsPanel.severityErrors_one'
    : 'diagnosticsPanel.severityErrors_other';
}

function remedyCategoryForRow(row: RfDiagnosticRow): keyof typeof DIAGNOSTICS_CATEGORY_STYLES {
  if (
    row.reticulumRepairKind === 'repair_config' ||
    row.reticulumRepairKind === 'add_auto' ||
    row.reticulumRepairKind === 'open_interfaces'
  ) {
    return 'Configuration';
  }
  if (
    row.reticulumRepairKind === 'restart_stack' ||
    row.reticulumRepairKind === 'disable_share_instance'
  ) {
    return 'Software';
  }
  if (row.reticulumRepairKind === 'apply_preset') {
    return 'Hardware';
  }
  return 'Configuration';
}

export function ReticulumDiagnosticsSection({
  rows,
  onNavigateToConnection,
  onRefreshDiagnostics,
}: ReticulumDiagnosticsSectionProps) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const requestInterfaceEdit = useReticulumUiStore((s) => s.requestInterfaceEdit);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const reticulumRows = useMemo(
    () => rows.filter((r): r is RfDiagnosticRow => r.kind === 'rf' && isReticulumDiagnosticRow(r)),
    [rows],
  );

  const errorCount = reticulumRows.filter((r) => r.severity === 'error').length;
  const warningCount = reticulumRows.filter((r) => r.severity === 'warning').length;
  const meshHealth = reticulumMeshHealthBand(errorCount, warningCount);

  const reportRestartResult = useCallback(
    (res: RestartReticulumStackResult) => {
      if (!res.ok) {
        addToast(humanizeReticulumStackRestartError(res.message, t), 'error');
      } else if (!res.restarted && res.unavailable) {
        addToast(t('connectionPanel.reticulumInterfaces.restartStackUnavailable'), 'warning');
      }
    },
    [addToast, t],
  );

  const runRepair = useCallback(
    async (kinds: ReticulumConfigRepairKind[], rowKey: string) => {
      setBusyKey(rowKey);
      try {
        const res = await repairReticulumConfig(kinds);
        if (!res.ok) {
          addToast(res.error ?? t('diagnosticsPanel.reticulum.repairFailed'), 'error');
          return;
        }
        if (!res.repaired?.length) {
          addToast(t('diagnosticsPanel.reticulum.repairNoChanges'), 'warning');
          onRefreshDiagnostics?.();
          return;
        }
        addToast(t('diagnosticsPanel.reticulum.repairSuccess'), 'success');
        if (res.restart_required) {
          const restartRes = await restartReticulumStack({
            onRefresh: () => Promise.resolve(onRefreshDiagnostics?.()),
            logTag: 'ReticulumDiagnosticsSection',
          });
          reportRestartResult(restartRes);
          return;
        }
        onRefreshDiagnostics?.();
      } catch (e) {
        addToast(t('diagnosticsPanel.reticulum.repairFailed'), 'error');
        console.debug('[ReticulumDiagnosticsSection] repair', e);
      } finally {
        setBusyKey(null);
      }
    },
    [onRefreshDiagnostics, reportRestartResult, t, addToast],
  );

  const runDisable = useCallback(
    async (interfaceId: string, rowKey: string) => {
      setBusyKey(rowKey);
      try {
        await window.electronAPI.reticulum.proxyPost(
          `/api/v1/interfaces/${encodeURIComponent(interfaceId)}/disable`,
          {},
        );
        addToast(t('diagnosticsPanel.reticulum.disableSuccess'), 'success');
        onRefreshDiagnostics?.();
      } catch (e) {
        addToast(t('diagnosticsPanel.reticulum.disableFailed'), 'error');
        console.debug('[ReticulumDiagnosticsSection] disable', e);
      } finally {
        setBusyKey(null);
      }
    },
    [onRefreshDiagnostics, t, addToast],
  );

  const runAction = useCallback(
    async (row: RfDiagnosticRow) => {
      const kind = row.reticulumRepairKind;
      if (!kind) return;
      if (kind === 'edit') {
        if (row.reticulumInterfaceId) {
          requestInterfaceEdit(row.reticulumInterfaceId);
        }
        onNavigateToConnection?.();
        return;
      }
      if (kind === 'open_interfaces') {
        onNavigateToConnection?.();
        return;
      }
      if (kind === 'restart_stack') {
        setBusyKey(row.id);
        try {
          const restartRes = await restartReticulumStack({
            onRefresh: () => Promise.resolve(onRefreshDiagnostics?.()),
            logTag: 'ReticulumDiagnosticsSection',
          });
          reportRestartResult(restartRes);
        } finally {
          setBusyKey(null);
        }
        return;
      }
      if (kind === 'disable' && row.reticulumInterfaceId) {
        await runDisable(row.reticulumInterfaceId, row.id);
        return;
      }
      if (kind === 'repair_config') {
        await runRepair(['repair_config'], row.id);
        return;
      }
      if (kind === 'add_auto') {
        await runRepair(['add_auto'], row.id);
        return;
      }
      if (kind === 'disable_share_instance') {
        await runRepair(['disable_share_instance'], row.id);
        return;
      }
      if (kind === 'apply_preset') {
        await runRepair(['apply_preset'], row.id);
      }
    },
    [
      onNavigateToConnection,
      onRefreshDiagnostics,
      reportRestartResult,
      requestInterfaceEdit,
      runDisable,
      runRepair,
    ],
  );

  if (reticulumRows.length === 0) {
    return (
      <div className={`rounded-xl border p-4 ${meshHealth.bg}`}>
        <p className={`text-sm font-semibold ${meshHealth.textColor}`}>
          {t(asAppTranslationKey(meshHealth.labelKey))}
        </p>
        <p className="text-muted mt-1 text-xs">{t('diagnosticsPanel.reticulum.noIssues')}</p>
      </div>
    );
  }

  const grouped = (['error', 'warning', 'info'] as const).map((severity) => ({
    severity,
    rows: reticulumRows.filter((r) => r.severity === severity),
  }));

  return (
    <div className="space-y-4">
      <div className={`rounded-xl border p-4 ${meshHealth.bg}`}>
        <p className={`text-sm font-semibold ${meshHealth.textColor}`}>
          {t(asAppTranslationKey(meshHealth.labelKey))}
        </p>
        <p className="text-muted mt-1 text-xs">
          {t('diagnosticsPanel.reticulum.summary', {
            errors: errorCount,
            warnings: warningCount,
          })}
        </p>
      </div>

      <div className="border-ink-700 overflow-auto rounded-lg border">
        <table className="w-full min-w-[32rem] text-left text-sm">
          <thead className="bg-deep-black text-muted sticky top-0">
            <tr>
              <th className="px-4 py-2 font-medium">
                {t('diagnosticsPanel.reticulum.colInterface')}
              </th>
              <th className="px-4 py-2 font-medium">{t('diagnosticsPanel.reticulum.colIssue')}</th>
              <th className="px-4 py-2 font-medium">{t('diagnosticsPanel.reticulum.colFix')}</th>
              <th className="px-4 py-2 font-medium">{t('diagnosticsPanel.reticulum.colAction')}</th>
            </tr>
          </thead>
          <tbody className="divide-ink-700/50 divide-y">
            {grouped.map(({ severity, rows: groupRows }) =>
              groupRows.length > 0 ? (
                <React.Fragment key={`group-${severity}`}>
                  <tr className={DIAGNOSTICS_SEVERITY_HEADER[severity]}>
                    <td colSpan={4} className="px-4 py-1.5 text-xs font-semibold uppercase">
                      <SeverityIcon severity={severity} />{' '}
                      {t(asAppTranslationKey(severityHeaderKey(severity, groupRows.length)), {
                        count: groupRows.length,
                      })}
                    </td>
                  </tr>
                  {groupRows.map((row) => {
                    const category = remedyCategoryForRow(row);
                    const rawRepairKind = row.reticulumRepairKind;
                    const repairKind =
                      rawRepairKind === 'disable' && !row.reticulumInterfaceId
                        ? undefined
                        : rawRepairKind;
                    const paramName =
                      typeof row.causeI18n?.params?.name === 'string' &&
                      row.causeI18n.params.name.trim()
                        ? row.causeI18n.params.name
                        : undefined;
                    const interfaceLabel =
                      paramName ??
                      (row.reticulumInterfaceId
                        ? (/"([^"]+)"/.exec(row.cause)?.[1] ?? t('common.emDash'))
                        : t('diagnosticsPanel.reticulum.stackScope'));
                    return (
                      <tr key={row.id} className="hover:bg-secondary-dark/50">
                        <td className="text-ink-200 px-4 py-2.5">{interfaceLabel}</td>
                        <td
                          className={`px-4 py-2.5 text-xs ${DIAGNOSTICS_SEVERITY_TEXT[severity]}`}
                        >
                          <div className="max-w-md">
                            {row.causeI18n ? translateReticulumDiagnosticCause(t, row) : row.cause}
                            {row.condition === 'reticulum/announce-bus-pressure' ? (
                              <ul className="text-muted text-label text-ink-400 mt-1.5 list-disc space-y-0.5 pl-4 font-normal">
                                {typeof row.causeI18n?.params?.hotInterface === 'string' ? (
                                  <li>
                                    {t(
                                      'diagnosticsPanel.reticulum.runtime.announceBusPressureTipHotInterface',
                                      { name: row.causeI18n.params.hotInterface },
                                    )}
                                  </li>
                                ) : null}
                                {typeof row.causeI18n?.params?.boundaryHubs === 'string' ? (
                                  <li>
                                    {t(
                                      'diagnosticsPanel.reticulum.runtime.announceBusPressureTipBoundaryHubs',
                                      { hubs: row.causeI18n.params.boundaryHubs },
                                    )}
                                  </li>
                                ) : null}
                                {typeof row.causeI18n?.params?.txSaturatedIfaces === 'string' ? (
                                  <li>
                                    {t(
                                      'diagnosticsPanel.reticulum.runtime.announceBusPressureTipTxSaturated',
                                      { names: row.causeI18n.params.txSaturatedIfaces },
                                    )}
                                  </li>
                                ) : null}
                                {RETICULUM_ANNOUNCE_BUS_PRESSURE_TIP_I18N_KEYS.map((key) => (
                                  <li key={key}>{t(key)}</li>
                                ))}
                              </ul>
                            ) : null}
                            {row.condition === 'reticulum/audit/shared_instance_conflict' ? (
                              <ReticulumSystemRnsExplainer className="text-label text-ink-300 mt-1.5 space-y-1 font-normal" />
                            ) : null}
                          </div>
                        </td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`text-2xs inline-block rounded px-2 py-0.5 font-medium whitespace-nowrap ${DIAGNOSTICS_CATEGORY_STYLES[category]}`}
                          >
                            {t(
                              asAppTranslationKey(
                                `diagnosticsPanel.reticulum.remedy.${category.toLowerCase()}`,
                              ),
                            )}
                          </span>
                        </td>
                        <td className="px-4 py-2.5">
                          {repairKind ? (
                            <button
                              type="button"
                              disabled={busyKey === row.id}
                              onClick={() => {
                                void runAction(row);
                              }}
                              className="bg-secondary-dark text-ink-300 hover:bg-ink-600 rounded px-2 py-1 text-xs disabled:opacity-40"
                              aria-label={t(`diagnosticsPanel.reticulum.action.${repairKind}`)}
                            >
                              {t(`diagnosticsPanel.reticulum.action.${repairKind}`)}
                            </button>
                          ) : (
                            <span className="text-muted text-xs">{t('common.emDash')}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </React.Fragment>
              ) : null,
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
