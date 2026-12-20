import {
  ArrowLeft,
  ArrowRight,
  Code,
  Eraser,
  FingerprintPattern,
  House,
  MoveHorizontal,
  RotateCw,
  Star,
} from 'lucide-react-motion';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import NomadMicronPageView from '@/renderer/components/NomadMicronPageView';
import { DocsSiteLink } from '@/renderer/components/ui/DocsSiteLink';
import { INPUT_BOX_SM_CLASS } from '@/renderer/components/ui/formClasses';
import { SegmentedControl } from '@/renderer/components/ui/SegmentedControl';
import { DEFAULT_NOMAD_NODE_PAGE_PATH, isNomadMicronPage } from '@/renderer/lib/nomad/micronParser';
import {
  nomadNetworkEmptyListKey,
  nomadNetworkSearchPlaceholderKey,
} from '@/renderer/lib/nomad/nomadNetworkTabHelpers';
import {
  readNomadSnapshot,
  type SatelliteNomadNode,
} from '@/renderer/lib/satellite/satelliteSnapshots';
import { RETICULUM_NOMAD_DOCS_URL } from '@/shared/docsSite';

import { asAppTranslationKey } from '../../../lib/i18nKeys';
import type { SatelliteHostProps } from '../SatellitePanelWindow';

function NomadPageDirectory({
  nodes,
  identityId,
  command,
}: {
  nodes: readonly SatelliteNomadNode[];
  identityId: string | null;
  command: SatelliteHostProps['command'];
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<'favourites' | 'announces'>('favourites');
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const rows = nodes.filter((node) => {
    if (tab === 'favourites' && !node.favorited) return false;
    if (!needle) return true;
    return node.name.toLowerCase().includes(needle) || node.hash.toLowerCase().includes(needle);
  });
  const searchLabel = t(asAppTranslationKey(nomadNetworkSearchPlaceholderKey(tab)));

  return (
    <aside
      aria-label={t('nomadNetwork.title')}
      className="border-ink-800 flex w-72 shrink-0 flex-col border-r"
    >
      <div className="shrink-0 p-2">
        <SegmentedControl
          aria-label={t('nomadNetwork.title')}
          value={tab}
          onChange={setTab}
          className="w-full flex-wrap"
          options={[
            { value: 'favourites', label: t('nomadNetwork.favourites') },
            { value: 'announces', label: t('nomadNetwork.announces') },
          ]}
        />
      </div>
      <div className="shrink-0 px-2 pb-2">
        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          placeholder={searchLabel}
          aria-label={searchLabel}
          className={`${INPUT_BOX_SM_CLASS} w-full`}
        />
      </div>
      {rows.length === 0 ? (
        <p className="text-muted px-3 text-sm">
          {t(asAppTranslationKey(nomadNetworkEmptyListKey(tab)))}
        </p>
      ) : (
        <ul className="min-h-0 flex-1 space-y-0.5 overflow-auto px-2 pb-2">
          {rows.map((node) => (
            <li key={node.hash}>
              <button
                type="button"
                className="hover:bg-ink-800 text-ink-100 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm"
                aria-label={t('nomadNetwork.openNode', { name: node.name })}
                onClick={() => {
                  command('nomadOpenNode', { hash: node.hash, identityId });
                }}
              >
                <span className="min-w-0 flex-1 truncate">{node.name}</span>
                {node.hops != null ? (
                  <span className="text-muted shrink-0 text-xs">
                    {t('nomadNetwork.hopsAway', { count: node.hops })}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

/**
 * Nomad favourites and announces beside the browser chrome, plus keep-on-top.
 * Opening a page and downloads are performed by the main window.
 */
export function SatelliteNomadHost({ snapshot, command, windowActions }: SatelliteHostProps) {
  const { t } = useTranslation();
  const data = readNomadSnapshot(snapshot);
  const pageKey = `${data?.hash ?? ''}\0${data?.path ?? ''}\0${data?.urlBar ?? ''}`;
  const [pageUi, setPageUi] = useState({
    pageKey: '',
    fitWidth: true,
    showSource: false,
    urlDraft: '',
  });
  // Reset local chrome when the main window navigates to another page/URL.
  if (data && pageUi.pageKey !== pageKey) {
    setPageUi({
      pageKey,
      fitWidth: data.fitWidth,
      showSource: false,
      urlDraft: data.urlBar,
    });
  }

  const { fitWidth, showSource, urlDraft } = pageUi;
  const directory = data ? (
    <NomadPageDirectory nodes={data.nodes} identityId={data.identityId} command={command} />
  ) : null;

  if (!data?.hash || data.content == null) {
    return (
      <div className="flex h-full min-h-0">
        {directory}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 justify-end p-2">{windowActions}</div>
          <p className="text-muted p-4 text-sm">{t('satellitePanel.nomad.empty')}</p>
          {data ? (
            <form
              className="border-ink-700/60 flex shrink-0 gap-2 border-t p-2"
              onSubmit={(event) => {
                event.preventDefault();
                command('nomadSubmitUrl', { url: urlDraft, identityId: data.identityId });
              }}
            >
              <input
                type="text"
                value={urlDraft}
                onChange={(event) => {
                  const next = event.target.value;
                  setPageUi((prev) => ({ ...prev, urlDraft: next }));
                }}
                aria-label={t('nomadNetwork.urlBarAria')}
                placeholder={t('nomadNetwork.pagePath')}
                className={`${INPUT_BOX_SM_CLASS} min-w-0 flex-1 font-mono`}
              />
              <button
                type="submit"
                className="border-ink-600 text-ink-200 hover:bg-ink-800 shrink-0 rounded border px-3 py-1.5 text-xs"
                aria-label={t('nomadNetwork.goToUrl')}
              >
                {t('nomadNetwork.goToUrl')}
              </button>
            </form>
          ) : null}
        </div>
      </div>
    );
  }
  const identityId = data.identityId;
  const hash = data.hash;
  const path = data.path;
  const title = data.displayName?.trim() || hash.slice(0, 16);

  return (
    <div className="flex h-full min-h-0">
      {directory}
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <div className="border-ink-700/60 flex shrink-0 flex-wrap items-center gap-2 border-b p-2">
          <span className="text-ink-100 truncate font-medium">{title}</span>
          {data.hops != null ? (
            <span className="text-muted text-xs">
              {t('nomadNetwork.hopsAway', { count: data.hops })}
            </span>
          ) : null}
          <div className="ml-auto flex flex-wrap items-center gap-1">
            {windowActions}
            <DocsSiteLink href={RETICULUM_NOMAD_DOCS_URL} />
            <button
              type="button"
              disabled={!data.sidecarRunning}
              className="rounded border border-purple-600 px-2 py-1 text-xs text-purple-300 hover:bg-purple-900/30 disabled:opacity-40"
              aria-label={t('nomadNetwork.sendMessageAria', { name: title })}
              title={t('nomadNetwork.sendMessageAria', { name: title })}
              onClick={() => {
                command('nomadOpenDm', { destinationHash: hash, identityId });
              }}
            >
              {t('nomadNetwork.sendMessage')}
            </button>
            <button
              type="button"
              disabled={!data.sidecarRunning}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-md border disabled:opacity-40 ${
                data.identifying
                  ? 'border-bright-green/60 bg-bright-green/20 text-bright-green'
                  : 'border-ink-700 text-ink-200 hover:bg-ink-800'
              }`}
              aria-label={
                data.identifying
                  ? t('nomadNetwork.identifyStopAria', { name: title })
                  : t('nomadNetwork.identifyEnableAria', { name: title })
              }
              aria-pressed={data.identifying}
              onClick={() => {
                command('nomadToggleIdentify', { identityId });
              }}
            >
              <FingerprintPattern aria-hidden className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!data.canGoBack}
              className="border-ink-700 text-ink-200 hover:bg-ink-800 inline-flex h-7 w-7 items-center justify-center rounded-md border disabled:opacity-40"
              aria-label={t('nomadNetwork.back')}
              title={t('nomadNetwork.back')}
              onClick={() => {
                command('nomadHistory', { delta: -1, identityId });
              }}
            >
              <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!data.canGoForward}
              className="border-ink-700 text-ink-200 hover:bg-ink-800 inline-flex h-7 w-7 items-center justify-center rounded-md border disabled:opacity-40"
              aria-label={t('nomadNetwork.forward')}
              title={t('nomadNetwork.forward')}
              onClick={() => {
                command('nomadHistory', { delta: 1, identityId });
              }}
            >
              <ArrowRight aria-hidden className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className="border-ink-700 text-ink-200 hover:bg-ink-800 inline-flex h-7 w-7 items-center justify-center rounded-md border"
              aria-label={t('nomadNetwork.homePage')}
              title={t('nomadNetwork.homePage')}
              onClick={() => {
                command('nomadNavigate', {
                  hash,
                  path: DEFAULT_NOMAD_NODE_PAGE_PATH,
                  identityId,
                });
              }}
            >
              <House aria-hidden className="h-3.5 w-3.5" />
            </button>
            {isNomadMicronPage(data.contentType ?? undefined, path) ? (
              <button
                type="button"
                className={`inline-flex h-7 w-7 items-center justify-center rounded-md border ${
                  showSource
                    ? 'border-bright-green/60 bg-bright-green/20 text-bright-green'
                    : 'border-ink-700 text-ink-200 hover:bg-ink-800'
                }`}
                aria-label={
                  showSource ? t('nomadNetwork.hideSource') : t('nomadNetwork.showSource')
                }
                aria-pressed={showSource}
                onClick={() => {
                  setPageUi((prev) => ({ ...prev, showSource: !prev.showSource }));
                }}
              >
                <Code aria-hidden className="h-3.5 w-3.5" />
              </button>
            ) : null}
            <button
              type="button"
              className={`inline-flex h-7 w-7 items-center justify-center rounded-md border ${
                fitWidth
                  ? 'border-bright-green/60 bg-bright-green/20 text-bright-green'
                  : 'border-ink-700 text-ink-200 hover:bg-ink-800'
              }`}
              aria-label={fitWidth ? t('nomadNetwork.openWidth') : t('nomadNetwork.fitWidth')}
              aria-pressed={fitWidth}
              onClick={() => {
                setPageUi((prev) => ({ ...prev, fitWidth: !prev.fitWidth }));
              }}
            >
              <MoveHorizontal aria-hidden className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className="border-ink-700 text-ink-200 hover:bg-ink-800 inline-flex h-7 w-7 items-center justify-center rounded-md border"
              aria-label={t('nomadNetwork.reloadPage')}
              title={t('nomadNetwork.reloadPage')}
              onClick={() => {
                command('nomadNavigate', { hash, path, identityId, forceReload: true });
              }}
            >
              <RotateCw aria-hidden className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className="border-ink-700 text-ink-200 hover:bg-ink-800 inline-flex h-7 w-7 items-center justify-center rounded-md border"
              aria-label={t('nomadNetwork.clearBrowserCaches')}
              title={t('nomadNetwork.clearBrowserCachesHint')}
              onClick={() => {
                command('nomadClearCaches', { identityId });
              }}
            >
              <Eraser aria-hidden className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <form
          className="border-ink-700/60 flex shrink-0 gap-2 border-b p-2"
          onSubmit={(event) => {
            event.preventDefault();
            command('nomadSubmitUrl', { url: urlDraft, identityId });
          }}
        >
          <input
            type="text"
            value={urlDraft}
            onChange={(event) => {
              const next = event.target.value;
              setPageUi((prev) => ({ ...prev, urlDraft: next }));
            }}
            aria-label={t('nomadNetwork.urlBarAria')}
            placeholder={t('nomadNetwork.pagePath')}
            className={`${INPUT_BOX_SM_CLASS} min-w-0 flex-1 font-mono`}
          />
          <button
            type="button"
            disabled={!data.sidecarRunning}
            className={`rounded-control inline-flex h-8 w-8 shrink-0 items-center justify-center disabled:opacity-40 ${
              data.favorited ? 'text-yellow-400' : 'text-muted hover:text-ink-200'
            }`}
            aria-label={
              data.favorited
                ? t('nomadNetwork.unfavoriteSiteAria', { name: title })
                : t('nomadNetwork.favoriteSiteAria', { name: title })
            }
            aria-pressed={data.favorited}
            onClick={() => {
              command('nomadToggleFavorite', { identityId });
            }}
          >
            <Star aria-hidden className="h-4 w-4" fill={data.favorited ? 'currentColor' : 'none'} />
          </button>
          <button
            type="submit"
            className="border-ink-600 text-ink-200 hover:bg-ink-800 shrink-0 rounded border px-3 py-1.5 text-xs"
            aria-label={t('nomadNetwork.goToUrl')}
          >
            {t('nomadNetwork.goToUrl')}
          </button>
        </form>

        <div className="min-h-0 flex-1 overflow-auto p-3">
          {showSource ? (
            <pre className="text-ink-200 font-mono text-xs whitespace-pre-wrap">{data.content}</pre>
          ) : isNomadMicronPage(data.contentType ?? undefined, path) ? (
            <NomadMicronPageView
              content={data.content}
              defaultPagePath={DEFAULT_NOMAD_NODE_PAGE_PATH}
              pagePath={path}
              selectedHash={hash}
              fitWidth={fitWidth}
              onNavigate={(nextHash, nextPath, requestData) => {
                command('nomadNavigate', {
                  hash: nextHash,
                  path: nextPath,
                  requestData,
                  identityId,
                });
              }}
              onDownloadFile={(nextHash, nextPath) => {
                command('nomadDownload', { hash: nextHash, path: nextPath, identityId });
              }}
              onOpenDm={(destinationHash) => {
                command('nomadOpenDm', { destinationHash, identityId });
              }}
            />
          ) : (
            <pre className="text-ink-200 font-mono text-xs whitespace-pre-wrap">{data.content}</pre>
          )}
        </div>
      </div>
    </div>
  );
}
