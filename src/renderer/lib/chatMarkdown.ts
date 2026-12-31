/**
 * Sanitized chat markdown subset: bold / italic / strike / inline code / links.
 * No raw HTML — angle brackets and unknown constructs stay as text nodes.
 */
import type { ReactNode } from 'react';
import { createElement, Fragment } from 'react';

import { isSafeChatUrl } from './chatMentionSegments';

export type ChatMarkdownNode =
  | { type: 'text'; value: string }
  | { type: 'bold'; children: ChatMarkdownNode[] }
  | { type: 'italic'; children: ChatMarkdownNode[] }
  | { type: 'strike'; children: ChatMarkdownNode[] }
  | { type: 'code'; value: string }
  | { type: 'link'; href: string; children: ChatMarkdownNode[] };

const ESCAPE_HTML_RE = /[&<>"']/g;
const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function findClosingUnderscore(input: string, from: number, marker: '_' | '__'): number {
  let pos = from;
  while (pos < input.length) {
    const end = input.indexOf(marker, pos);
    if (end === -1) return -1;
    const afterIdx = end + marker.length;
    const afterChar = afterIdx < input.length ? input[afterIdx] : '';
    const precededByMarker = marker === '_' && input[end - 1] === '_';
    if (!precededByMarker && afterChar !== '_' && (!afterChar || !WORD_CHAR_RE.test(afterChar))) {
      return end;
    }
    pos = end + 1;
  }
  return -1;
}
const ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escape characters that could form HTML if ever concatenated into markup. */
export function escapeChatHtmlText(text: string): string {
  return text.replace(ESCAPE_HTML_RE, (ch) => ESCAPE_MAP[ch] ?? ch);
}

/**
 * Parse a restricted markdown subset. Raw HTML tags are treated as plain text
 * (never interpreted as DOM).
 */
export function parseChatMarkdown(input: string): ChatMarkdownNode[] {
  return parseInline(input);
}

function parseInline(input: string): ChatMarkdownNode[] {
  const nodes: ChatMarkdownNode[] = [];
  let i = 0;
  let textBuf = '';
  // High-water marks: once a closing delimiter search reaches EOF without a valid match,
  // no later opening position in this pass can find one either (keeps parsing O(n)).
  let noSingleUnderscoreCloseFrom = input.length;
  let noDoubleUnderscoreCloseFrom = input.length;
  let noCloseBracketFrom = input.length;

  const flushText = () => {
    if (!textBuf) return;
    nodes.push({ type: 'text', value: textBuf });
    textBuf = '';
  };

  while (i < input.length) {
    if (input[i] === '`') {
      const end = input.indexOf('`', i + 1);
      if (end !== -1) {
        flushText();
        nodes.push({ type: 'code', value: input.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    if (input[i] === '[' && i + 1 < noCloseBracketFrom) {
      const labelEnd = input.indexOf(']', i + 1);
      if (labelEnd === -1) {
        noCloseBracketFrom = i + 1;
      } else if (input[labelEnd + 1] === '(') {
        const urlEnd = input.indexOf(')', labelEnd + 2);
        if (urlEnd !== -1) {
          const label = input.slice(i + 1, labelEnd);
          const href = input.slice(labelEnd + 2, urlEnd).trim();
          if (isSafeChatUrl(href)) {
            flushText();
            nodes.push({ type: 'link', href, children: parseInline(label) });
            i = urlEnd + 1;
            continue;
          }
        }
      }
    }

    if ((input.startsWith('**', i) || input.startsWith('__', i)) && input.length > i + 2) {
      const marker = input.slice(i, i + 2);
      const validStart = marker !== '__' || i === 0 || !WORD_CHAR_RE.test(input[i - 1]);
      if (validStart) {
        let end = -1;
        if (marker === '__') {
          if (i + 2 < noDoubleUnderscoreCloseFrom) {
            end = findClosingUnderscore(input, i + 2, '__');
            if (end === -1) noDoubleUnderscoreCloseFrom = i + 2;
          }
        } else {
          end = input.indexOf(marker, i + 2);
        }
        if (end > i + 2) {
          flushText();
          nodes.push({ type: 'bold', children: parseInline(input.slice(i + 2, end)) });
          i = end + 2;
          continue;
        }
      }
    }

    if (input.startsWith('~~', i) && input.length > i + 2) {
      const end = input.indexOf('~~', i + 2);
      if (end > i + 2) {
        flushText();
        nodes.push({ type: 'strike', children: parseInline(input.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }

    if (
      (input[i] === '*' || input[i] === '_') &&
      input[i + 1] !== input[i] &&
      input.length > i + 1
    ) {
      const marker = input[i];
      const validStart = marker !== '_' || i === 0 || !WORD_CHAR_RE.test(input[i - 1]);
      if (validStart) {
        let end = -1;
        if (marker === '_') {
          if (i + 1 < noSingleUnderscoreCloseFrom) {
            end = findClosingUnderscore(input, i + 1, '_');
            if (end === -1) noSingleUnderscoreCloseFrom = i + 1;
          }
        } else {
          end = input.indexOf(marker, i + 1);
        }
        if (end > i + 1 && input[end + 1] !== marker) {
          flushText();
          nodes.push({ type: 'italic', children: parseInline(input.slice(i + 1, end)) });
          i = end + 1;
          continue;
        }
      }
    }

    textBuf += input[i];
    i += 1;
  }

  flushText();
  return nodes;
}

export type ChatMarkdownTextRenderer = (text: string, key: string) => ReactNode;

/** Render parsed markdown to React nodes (text is never injected as HTML). */
export function renderChatMarkdownNodes(
  nodes: ChatMarkdownNode[],
  keyPrefix = 'md',
  renderText?: ChatMarkdownTextRenderer,
): ReactNode {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (node.type) {
      case 'text':
        return createElement(
          Fragment,
          { key },
          renderText ? renderText(node.value, key) : node.value,
        );
      case 'bold':
        return createElement(
          'strong',
          { key },
          renderChatMarkdownNodes(node.children, key, renderText),
        );
      case 'italic':
        return createElement(
          'em',
          { key },
          renderChatMarkdownNodes(node.children, key, renderText),
        );
      case 'strike':
        return createElement('s', { key }, renderChatMarkdownNodes(node.children, key, renderText));
      case 'code':
        return createElement(
          'code',
          { key, className: 'bg-ink-800 rounded px-1 font-mono text-[0.9em]' },
          renderText ? renderText(node.value, key) : node.value,
        );
      case 'link':
        return createElement(
          'a',
          {
            key,
            href: node.href,
            target: '_blank',
            rel: 'noopener noreferrer',
            className: 'text-bright-green underline',
          },
          renderChatMarkdownNodes(node.children, key, renderText),
        );
      default: {
        const _exhaustive: never = node;
        throw new Error(`Unhandled markdown node: ${String(_exhaustive)}`);
      }
    }
  });
}

/** Wrap the current selection (or caret) in markdown markers inside a composer value. */
export function wrapSelectionWithMarkdown(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  before: string,
  after: string = before,
): { next: string; selectionStart: number; selectionEnd: number } {
  const start = Math.max(0, Math.min(selectionStart, value.length));
  const end = Math.max(start, Math.min(selectionEnd, value.length));
  const selected = value.slice(start, end);
  const next = value.slice(0, start) + before + selected + after + value.slice(end);
  if (selected.length === 0) {
    const caret = start + before.length;
    return { next, selectionStart: caret, selectionEnd: caret };
  }
  return {
    next,
    selectionStart: start,
    selectionEnd: start + before.length + selected.length + after.length,
  };
}
