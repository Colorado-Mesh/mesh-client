import { RETICULUM_INTERFACE_CATALOG } from '@/renderer/lib/reticulum/reticulumInterfaceCatalog';
import {
  normalizeReticulumInterfaceMode,
  reticulumInterfaceModeLabelKey,
} from '@/renderer/lib/reticulum/reticulumInterfaceMode';
import type { Translate } from '@/renderer/lib/translateTypes';

import { asAppTranslationKey } from '../i18nKeys';

/**
 * Display acronyms for Reticulum interface wire types — not passed through
 * auto-translate. Sourced from the shared catalog so adding a type in one place
 * is enough.
 */
export const RETICULUM_IFACE_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  Object.entries(RETICULUM_INTERFACE_CATALOG).map(([type, entry]) => [type, entry.label]),
);

export function reticulumIfaceTypeLabel(type: string): string {
  return RETICULUM_IFACE_TYPE_LABELS[type] ?? type;
}

function reticulumIfaceStatusKey(status: string): string {
  return `connectionPanel.reticulumInterfaces.status.${status}`;
}

export function formatReticulumInterfaceRowSummary(
  t: Translate,
  iface: { name: string; type: string; status: string; mode?: string | null },
): string {
  const statusKey = reticulumIfaceStatusKey(iface.status);
  const statusLabel = t(asAppTranslationKey(statusKey), { defaultValue: iface.status });
  const typeLabel = reticulumIfaceTypeLabel(iface.type);
  const mode = normalizeReticulumInterfaceMode(iface.mode);
  if (mode) {
    return t('connectionPanel.reticulumInterfaces.rowSummaryWithMode', {
      name: iface.name,
      type: typeLabel,
      mode: t(asAppTranslationKey(reticulumInterfaceModeLabelKey(mode))),
      status: statusLabel,
    });
  }
  return t('connectionPanel.reticulumInterfaces.rowSummary', {
    name: iface.name,
    type: typeLabel,
    status: statusLabel,
  });
}
