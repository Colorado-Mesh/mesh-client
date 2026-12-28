import { MapPin } from 'lucide-react-motion';
import type { ReactNode } from 'react';
import { memo, useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ChatInlineImage } from '@/renderer/components/chat/ChatInlineImage';
import {
  DroneReportCard,
  FirmwareBotReplyCard,
  HealthCheckCodeChip,
  RncpControlChip,
  SignalReportChip,
} from '@/renderer/components/chat/ChatStructuredPayloads';
import { ContactTupleCard } from '@/renderer/components/chat/ContactTupleCard';
import { buildStaticTileUrl, parseLocationMessage } from '@/renderer/lib/chatLocationUtils';
import { parseChatMarkdown, renderChatMarkdownNodes } from '@/renderer/lib/chatMarkdown';
import { isSafeChatUrl, parseChatMentionSegments } from '@/renderer/lib/chatMentionSegments';
import { parseDroneReport } from '@/renderer/lib/droneReportParse';
import {
  parseFirmwareBotReply,
  stripFirmwareBotRequestToken,
} from '@/renderer/lib/firmwareBotReplyParse';
import { parseHealthCheckCode } from '@/renderer/lib/healthCheckCode';
import { isHumanSignalSource, parseHopReport } from '@/renderer/lib/hopReportParse';
import { meshTilesAvailable } from '@/renderer/lib/mapBasemapUtils';
import {
  meshcoreGiphyMediaUrl,
  meshcoreGiphyPageUrl,
  parseMeshcoreGifId,
} from '@/renderer/lib/meshcoreGifWire';
import { stripSarnegTag } from '@/renderer/lib/sarneg/codec';
import { parseSignalReport } from '@/renderer/lib/signalReportParse';
import { isLikelyDirectImageUrl } from '@/shared/chatDirectImageUrl';
import {
  findContactTuples,
  type MeshcoreContactTuple,
  stripContactTuples,
} from '@/shared/meshcoreContactTuple';
import { classifyRncpControlBody, stripRncpSentinels } from '@/shared/rncpRequestEnable';

function highlightCaseInsensitive(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const lowerText = text.toLowerCase();
  const lowerQuery = q.toLowerCase();
  const nodes: ReactNode[] = [];
  let start = 0;
  while (start < text.length) {
    const idx = lowerText.indexOf(lowerQuery, start);
    if (idx === -1) {
      if (start < text.length) {
        nodes.push(<span key={start}>{text.slice(start)}</span>);
      }
      break;
    }
    if (idx > start) {
      nodes.push(<span key={start}>{text.slice(start, idx)}</span>);
    }
    nodes.push(
      <mark key={idx} className="rounded bg-yellow-500/40 px-0.5 text-yellow-200">
        {text.slice(idx, idx + q.length)}
      </mark>,
    );
    start = idx + q.length;
  }
  if (nodes.length === 0) return text;
  return <>{nodes}</>;
}

interface LinkPreviewData {
  title: string;
  description?: string;
  image?: string;
  /** Present when the URL itself is a raster image (not an HTML page with og:image). */
  kind?: 'image';
}

const LINK_PREVIEW_FETCH_DEDUP_MAX = 128;
const linkPreviewFetchByUrl = new Map<string, Promise<LinkPreviewData | null>>();

function fetchLinkPreviewDeduped(url: string): Promise<LinkPreviewData | null> {
  const existing = linkPreviewFetchByUrl.get(url);
  if (existing) return existing;
  while (linkPreviewFetchByUrl.size >= LINK_PREVIEW_FETCH_DEDUP_MAX) {
    const oldest = linkPreviewFetchByUrl.keys().next().value;
    if (oldest === undefined) break;
    linkPreviewFetchByUrl.delete(oldest);
  }
  const pending = window.electronAPI.chat.linkPreview.fetch(url);
  linkPreviewFetchByUrl.set(url, pending);
  const cleanup = () => {
    if (linkPreviewFetchByUrl.get(url) === pending) {
      linkPreviewFetchByUrl.delete(url);
    }
  };
  // Handle both outcomes on the derived promise so failures do not become unhandled
  // rejections; the caller still observes rejection via the returned `pending` promise.
  void pending.then(cleanup, cleanup);
  return pending;
}

function DirectImageEmbed({
  url,
  imageSrc,
  title,
  onContentResize,
}: Readonly<{
  url: string;
  imageSrc: string;
  title: string;
  onContentResize?: () => void;
}>) {
  const { t } = useTranslation();

  return (
    <ChatInlineImage
      src={imageSrc}
      alt={t('chatPayload.directImage', { name: title })}
      href={url}
      title={t('chatPayload.directImageOpen')}
      onContentResize={onContentResize}
    />
  );
}

function LinkPreview({
  url,
  onContentResize,
}: Readonly<{ url: string; onContentResize?: () => void }>) {
  const [preview, setPreview] = useState<LinkPreviewData | null>(null);

  useEffect(() => {
    // Automatic remote content is intentional: previews, GIFs and map tiles must
    // work without a consent button. Disclosure of viewer IP, request timing and
    // tile coordinates is an accepted privacy risk. Link previews retain their
    // fetch limits; GIF and map-tile requests use separate paths.
    let cancelled = false;
    fetchLinkPreviewDeduped(url)
      .then((result: LinkPreviewData | null) => {
        if (!cancelled) setPreview(result);
      })
      .catch((e: unknown) => {
        console.debug('[renderer/components/ChatPayloadText] catch:', e);
      });
    return () => {
      cancelled = true;
    };
  }, [url]);

  useLayoutEffect(() => {
    if (preview) onContentResize?.();
  }, [preview, onContentResize]);

  if (!preview) return null;

  const showAsDirectImage =
    Boolean(preview.image) && (preview.kind === 'image' || isLikelyDirectImageUrl(url));
  if (showAsDirectImage && preview.image) {
    return (
      <DirectImageEmbed
        url={url}
        imageSrc={preview.image}
        title={preview.title}
        onContentResize={onContentResize}
      />
    );
  }

  let hostname = '';
  try {
    hostname = new URL(url).hostname;
  } catch (e: unknown) {
    console.debug('[renderer/components/ChatPayloadText] catch:', e);
  }

  return (
    <div className="mt-2 flex max-w-sm gap-3 rounded-md border border-cyan-500/20 bg-cyan-500/5 p-3">
      {preview.image && (
        <img
          src={preview.image}
          alt=""
          className="h-16 w-16 shrink-0 rounded object-cover"
          onError={(e) => {
            e.currentTarget.style.display = 'none';
          }}
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold text-cyan-100">{preview.title}</div>
        {preview.description && (
          <div className="mt-0.5 line-clamp-2 text-xs text-cyan-100/70">{preview.description}</div>
        )}
        {hostname && <div className="mt-1 truncate text-xs text-cyan-100/50">{hostname}</div>}
      </div>
    </div>
  );
}

function HttpsLinkPreview({
  url,
  onContentResize,
}: Readonly<{ url: string; onContentResize?: () => void }>) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return null;
  } catch (e: unknown) {
    console.debug('[renderer/components/ChatPayloadText] catch:', e);

    return null;
  }

  return <LinkPreview url={url} onContentResize={onContentResize} />;
}

function MeshcoreGifEmbed({
  gifId,
  query,
  onContentResize,
}: {
  gifId: string;
  query: string;
  onContentResize?: () => void;
}) {
  const { t } = useTranslation();
  const src = meshcoreGiphyMediaUrl(gifId);
  const pageUrl = meshcoreGiphyPageUrl(gifId);
  const wireText = `g:${gifId}`;

  return (
    <ChatInlineImage
      key={src}
      src={src}
      alt={t('chatPayload.meshcoreGif')}
      href={pageUrl}
      title={t('chatPayload.meshcoreGifOpen')}
      onContentResize={onContentResize}
      fallback={
        <span className="text-ink-300 whitespace-pre-wrap">
          {highlightCaseInsensitive(wireText, query)}
        </span>
      }
    />
  );
}

function LocationCard({
  lat,
  lon,
  mapUrl,
  query,
  onContentResize,
}: Readonly<{
  lat: number;
  lon: number;
  mapUrl: string;
  query: string;
  onContentResize?: () => void;
}>) {
  const { t } = useTranslation();
  // Without the tile scheme (plain-browser dev) the preview would only ever fail to load.
  const [tileFailed, setTileFailed] = useState(() => !meshTilesAvailable());
  const tileUrl = buildStaticTileUrl(lat, lon);
  const coordLabel = `${lat}, ${lon}`;

  return (
    <div className="space-y-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 p-2">
      {!tileFailed && (
        <img
          key={tileUrl}
          src={tileUrl}
          alt={t('chatPayload.locationCard.alt')}
          className="h-32 w-full rounded object-cover"
          onLoad={() => {
            onContentResize?.();
          }}
          onError={() => {
            setTileFailed(true);
          }}
        />
      )}
      <div className="flex items-center gap-1 text-xs text-cyan-100/90">
        <MapPin aria-hidden className="h-3.5 w-3.5 shrink-0" />
        <span>{highlightCaseInsensitive(coordLabel, query)}</span>
      </div>
      <a
        href={mapUrl}
        target="_blank"
        rel="noreferrer"
        className="text-xs text-cyan-400 underline hover:text-cyan-300"
      >
        {t('chatPayload.locationCard.openMaps')}
      </a>
    </div>
  );
}

export interface ChatPayloadTextProps {
  text: string;
  query: string;
  /** Fired when async link-preview content mounts and row height may have grown. */
  onContentResize?: () => void;
  /** Stable virtual row index/callback pair for memo-friendly resize notifications. */
  rowIndex?: number;
  onRowContentResize?: (rowIndex: number) => void;
  /** Active protocol supports rncp; otherwise rncp sentinel text is shown verbatim. */
  rncpControlEnabled?: boolean;
  /** Sender is a detected bot; hides its `[1a2b] ` request token even on unrecognized replies. */
  senderIsBot?: boolean;
  /** Reach-check code prefixes (App → Reach check); defaults to the saved setting. */
  healthCheckPrefixes?: readonly string[];
  /** MeshCore only: render `<key:type:name>` contact tuples as cards. */
  contactTuplesEnabled?: boolean;
  /** Called when the user presses Add on a contact card. */
  onAddContactCard?: (tuple: MeshcoreContactTuple) => Promise<boolean> | boolean;
}

/**
 * Renders chat body text with Meshtastic/MeshCore `@[Display Name]` tokens shown as
 * compact inline labels (brackets hidden), http/https URLs as clickable links that
 * open in the system browser, and optional search highlighting.
 */
export const ChatPayloadText = memo(function ChatPayloadText({
  text,
  query,
  onContentResize,
  rowIndex,
  onRowContentResize,
  rncpControlEnabled = false,
  senderIsBot = false,
  healthCheckPrefixes,
  contactTuplesEnabled = false,
  onAddContactCard,
}: ChatPayloadTextProps) {
  const { t } = useTranslation();
  const notifyContentResize = useCallback(() => {
    if (rowIndex != null) {
      onRowContentResize?.(rowIndex);
      return;
    }
    onContentResize?.();
  }, [onContentResize, onRowContentResize, rowIndex]);
  const allContactTuples = contactTuplesEnabled
    ? findContactTuples(text, Number.MAX_SAFE_INTEGER)
    : [];
  const contactTuples = allContactTuples.slice(0, 4);
  const hasContactTupleOverflow = allContactTuples.length > contactTuples.length;
  const contentText = contactTuples.length > 0 ? stripContactTuples(text) : text;
  const contactCards =
    contactTuples.length > 0 && onAddContactCard ? (
      <div className="mt-1 space-y-1">
        {contactTuples.map((tuple) => (
          <ContactTupleCard
            key={`${tuple.publicKeyHex}-${tuple.type}`}
            tuple={tuple}
            onAdd={onAddContactCard}
          />
        ))}
      </div>
    ) : null;
  const gifId = hasContactTupleOverflow ? null : parseMeshcoreGifId(contentText);
  if (gifId) {
    return (
      <div>
        <MeshcoreGifEmbed gifId={gifId} query={query} onContentResize={notifyContentResize} />
        {contactCards}
      </div>
    );
  }
  const rncpKind = rncpControlEnabled ? classifyRncpControlBody(contentText) : null;
  if (!rncpKind) {
    const droneReport = hasContactTupleOverflow ? null : parseDroneReport(contentText);
    if (droneReport) {
      return (
        <div>
          <DroneReportCard report={droneReport} onContentResize={notifyContentResize} />
          {contactCards}
        </div>
      );
    }
    const location = hasContactTupleOverflow ? null : parseLocationMessage(contentText);
    if (location) {
      return (
        <div>
          <LocationCard
            lat={location.lat}
            lon={location.lon}
            mapUrl={location.mapUrl}
            query={query}
            onContentResize={notifyContentResize}
          />
          {contactCards}
        </div>
      );
    }
  }
  const signalReport = rncpKind
    ? null
    : (parseSignalReport(contentText) ?? parseHopReport(contentText));
  const botSignalReport = signalReport && !isHumanSignalSource(signalReport.source);
  const firmwareBotReply = rncpKind ? null : parseFirmwareBotReply(contentText);
  const healthCheckCode = rncpKind ? null : parseHealthCheckCode(contentText, healthCheckPrefixes);
  let displayText = rncpKind ? stripRncpSentinels(contentText) : contentText;
  if (!rncpKind && (senderIsBot || botSignalReport || firmwareBotReply)) {
    displayText = stripFirmwareBotRequestToken(displayText).body;
  }
  const segments = parseChatMentionSegments(displayText);
  const sarnegTagged = stripSarnegTag(contentText).tagged;
  const previewUrls = sarnegTagged
    ? []
    : Array.from(
        new Set(
          segments
            .filter(
              (seg): seg is Extract<typeof seg, { kind: 'url' | 'mdlink' }> =>
                seg.kind === 'url' || seg.kind === 'mdlink',
            )
            .map((seg) => seg.url)
            .filter((url) => isSafeChatUrl(url)),
        ),
      );

  return (
    <div>
      {rncpKind && <RncpControlChip kind={rncpKind} />}
      <div>
        {segments.map((seg, i) =>
          seg.kind === 'mention' ? (
            seg.label ? (
              <span
                key={`m-${i}`}
                className="mx-0.5 inline-flex max-w-full rounded-md border border-cyan-500/35 bg-cyan-500/15 px-1 py-px align-baseline text-[0.92em] leading-snug font-medium text-cyan-100/95 first:ml-0"
                title={`@${seg.label}`}
                aria-label={t('chatPayload.mention', { label: seg.label })}
              >
                @{highlightCaseInsensitive(seg.label, query)}
              </span>
            ) : null
          ) : seg.kind === 'mdlink' ? (
            isSafeChatUrl(seg.url) ? (
              <a
                key={`ml-${i}`}
                href={seg.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-bright-green underline hover:brightness-110"
                title={seg.url}
              >
                {renderChatMarkdownNodes(
                  parseChatMarkdown(seg.label),
                  `ml-${i}`,
                  query.trim() ? (chunk) => highlightCaseInsensitive(chunk, query) : undefined,
                )}
              </a>
            ) : (
              <span key={`ml-${i}`} className="break-all whitespace-pre-wrap">
                {highlightCaseInsensitive(`[${seg.label}](${seg.url})`, query)}
              </span>
            )
          ) : seg.kind === 'url' ? (
            isSafeChatUrl(seg.url) ? (
              <a
                key={`u-${i}`}
                href={seg.url}
                target="_blank"
                rel="noreferrer"
                className="break-all text-cyan-400 underline hover:text-cyan-300"
                title={seg.url}
              >
                {highlightCaseInsensitive(seg.url, query)}
              </a>
            ) : (
              <span key={`u-${i}`} className="break-all whitespace-pre-wrap">
                {highlightCaseInsensitive(seg.url, query)}
              </span>
            )
          ) : (
            <span key={`t-${i}`} className="whitespace-pre-wrap">
              {renderChatMarkdownNodes(
                parseChatMarkdown(seg.text),
                `t-${i}`,
                query.trim() ? (chunk) => highlightCaseInsensitive(chunk, query) : undefined,
              )}
            </span>
          ),
        )}
      </div>
      {contactCards}
      {signalReport && <SignalReportChip report={signalReport} />}
      {firmwareBotReply && <FirmwareBotReplyCard reply={firmwareBotReply} />}
      {healthCheckCode && <HealthCheckCodeChip code={healthCheckCode} />}
      {previewUrls.length > 0 && (
        <div className="space-y-2">
          {previewUrls.map((url) => (
            <HttpsLinkPreview key={url} url={url} onContentResize={notifyContentResize} />
          ))}
        </div>
      )}
    </div>
  );
});
