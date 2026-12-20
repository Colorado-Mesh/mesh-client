import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { Translate } from '@/renderer/lib/translateTypes';
import { meshcoreGroupDataApplication } from '@/shared/meshcoreGroupData';

import { writeClipboardText } from '../lib/writeClipboardText';
import {
  type MeshcoreChannelDataEntry,
  useMeshcoreChannelDataStore,
} from '../stores/meshcoreChannelDataStore';

export interface MeshcoreChannelDataPanelProps {
  identityId: string | null;
}

function applicationLabel(entry: MeshcoreChannelDataEntry, t: Translate): string {
  const app = meshcoreGroupDataApplication(entry.dataType);
  if (app.kind === 'registered' && app.appName) return app.appName;
  if (app.kind === 'internal') return t('meshcoreChannelData.namespaceInternal');
  if (app.kind === 'testing') return t('meshcoreChannelData.namespaceTesting');
  return t('meshcoreChannelData.namespaceUnknown');
}

function channelLabel(entry: MeshcoreChannelDataEntry): string {
  if (entry.channelIdx != null) return `#${entry.channelIdx}`;
  if (entry.channelHash != null) return `0x${entry.channelHash.toString(16).padStart(2, '0')}`;
  return '—';
}

function dataTypeLabel(dataType: number): string {
  return `0x${dataType.toString(16).padStart(4, '0')}`;
}

function signalText(entry: MeshcoreChannelDataEntry, t: Translate): string {
  const parts: string[] = [];
  if (entry.snr != null) parts.push(`SNR ${entry.snr.toFixed(1)}`);
  if (entry.rssi != null) parts.push(`RSSI ${entry.rssi.toFixed(1)}`);
  if (entry.hopCount != null) {
    parts.push(t('meshcoreChannelData.hopsValue', { count: entry.hopCount }));
  }
  return parts.length > 0 ? parts.join(' · ') : t('common.emDash');
}

export default function MeshcoreChannelDataPanel({ identityId }: MeshcoreChannelDataPanelProps) {
  const { t } = useTranslation();
  const entries = useMeshcoreChannelDataStore((s) =>
    identityId ? (s.byIdentity[identityId] ?? EMPTY_ENTRIES) : EMPTY_ENTRIES,
  );
  const clear = useMeshcoreChannelDataStore((s) => s.clear);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = useMemo(
    () => entries.find((entry) => entry.id === selectedId) ?? null,
    [entries, selectedId],
  );

  if (!identityId) {
    return (
      <div data-panel-anchor="ChannelData" className="p-4">
        <p className="text-muted text-xs">{t('meshcoreChannelData.noIdentity')}</p>
      </div>
    );
  }

  return (
    <div data-panel-anchor="ChannelData" className="flex h-full min-h-0 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-ink-100 text-sm font-semibold">{t('meshcoreChannelData.title')}</h2>
          <p className="text-muted text-xs">{t('meshcoreChannelData.subtitle')}</p>
        </div>
        <button
          type="button"
          onClick={() => {
            clear(identityId);
          }}
          disabled={entries.length === 0}
          className="bg-secondary-dark text-ink-300 hover:bg-ink-600 rounded px-2 py-1 text-xs disabled:opacity-40"
          aria-label={t('meshcoreChannelData.clear')}
        >
          {t('meshcoreChannelData.clear')}
        </button>
      </div>
      {entries.length === 0 ? (
        <p className="text-muted text-xs">{t('meshcoreChannelData.empty')}</p>
      ) : (
        <div className="flex min-h-0 flex-1 gap-3">
          <div className="border-ink-700 min-w-0 flex-1 overflow-auto rounded-lg border">
            <table className="w-full min-w-112 text-left text-xs">
              <thead className="bg-deep-black text-muted sticky top-0">
                <tr>
                  <th className="px-3 py-2 font-medium">{t('meshcoreChannelData.colTime')}</th>
                  <th className="px-3 py-2 font-medium">{t('meshcoreChannelData.colChannel')}</th>
                  <th className="px-3 py-2 font-medium">{t('meshcoreChannelData.colType')}</th>
                  <th className="px-3 py-2 font-medium">{t('meshcoreChannelData.colApp')}</th>
                  <th className="px-3 py-2 font-medium">{t('meshcoreChannelData.colLength')}</th>
                  <th className="px-3 py-2 font-medium">{t('meshcoreChannelData.colSource')}</th>
                </tr>
              </thead>
              <tbody className="divide-ink-700/50 divide-y">
                {entries.map((entry) => (
                  <tr
                    key={entry.id}
                    onClick={() => {
                      setSelectedId(entry.id);
                    }}
                    className={`hover:bg-secondary-dark/50 cursor-pointer ${selectedId === entry.id ? 'bg-secondary-dark/60' : ''}`}
                  >
                    <td className="text-muted px-3 py-2 tabular-nums">
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          setSelectedId(entry.id);
                        }}
                        className="text-muted hover:text-ink-100 focus-visible:outline-brand-green cursor-pointer text-left underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
                        aria-label={t('meshcoreChannelData.selectEntryAria', {
                          channel: channelLabel(entry),
                          type: dataTypeLabel(entry.dataType),
                          app: applicationLabel(entry, t),
                        })}
                      >
                        {new Date(entry.receivedAt).toLocaleTimeString()}
                      </button>
                    </td>
                    <td className="px-3 py-2">{channelLabel(entry)}</td>
                    <td className="px-3 py-2 tabular-nums">{dataTypeLabel(entry.dataType)}</td>
                    <td className="px-3 py-2">{applicationLabel(entry, t)}</td>
                    <td className="px-3 py-2 tabular-nums">{entry.dataLength}</td>
                    <td className="px-3 py-2 uppercase">{entry.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="border-ink-700 w-80 shrink-0 overflow-auto rounded-lg border p-3 text-xs">
            {selected ? (
              <div className="space-y-2">
                <p>
                  <span className="text-muted">{t('meshcoreChannelData.detailType')}:</span>{' '}
                  {t('meshcoreChannelData.typeValue', {
                    type: dataTypeLabel(selected.dataType),
                    app: applicationLabel(selected, t),
                  })}
                </p>
                <p>
                  <span className="text-muted">{t('meshcoreChannelData.signal')}:</span>{' '}
                  {signalText(selected, t)}
                </p>
                <div>
                  <p className="text-muted">{t('meshcoreChannelData.hex')}:</p>
                  <p className="font-mono break-all">{selected.dataHex || t('common.emDash')}</p>
                  <button
                    type="button"
                    onClick={() => {
                      void writeClipboardText(selected.dataHex);
                    }}
                    className="bg-secondary-dark text-ink-300 hover:bg-ink-600 mt-1 rounded px-2 py-1 text-xs"
                    aria-label={t('meshcoreChannelData.copyHex')}
                  >
                    {t('meshcoreChannelData.copyHex')}
                  </button>
                </div>
                {selected.dataText != null && (
                  <div>
                    <p className="text-muted">{t('meshcoreChannelData.text')}:</p>
                    <p className="break-words whitespace-pre-wrap">{selected.dataText}</p>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-muted">{t('meshcoreChannelData.selectRow')}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const EMPTY_ENTRIES: MeshcoreChannelDataEntry[] = [];
