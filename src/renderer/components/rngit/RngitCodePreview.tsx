import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  highlightRngitCode,
  type RngitHighlightToken,
  rngitLanguageForPath,
} from '@/renderer/lib/rngit/rngitHighlight';

const TOKEN_COLOR_CLASSES: Record<string, string> = {
  'hljs-comment': 'text-ink-400',
  'hljs-quote': 'text-ink-400',
  'hljs-meta': 'text-ink-400',
  'hljs-keyword': 'text-bright-green',
  'hljs-selector-tag': 'text-bright-green',
  'hljs-literal': 'text-bright-green',
  'hljs-section': 'text-bright-green',
  'hljs-link': 'text-bright-green',
  'hljs-string': 'text-status-success',
  'hljs-regexp': 'text-status-success',
  'hljs-addition': 'text-status-success',
  'hljs-attribute': 'text-status-success',
  'hljs-template-tag': 'text-status-success',
  'hljs-number': 'text-status-warning',
  'hljs-symbol': 'text-status-warning',
  'hljs-bullet': 'text-status-warning',
  'hljs-variable': 'text-status-warning',
  'hljs-template-variable': 'text-status-warning',
  'hljs-tag': 'text-status-warning',
  'hljs-title': 'text-status-info',
  'hljs-built_in': 'text-status-info',
  'hljs-type': 'text-status-info',
  'hljs-selector-class': 'text-status-info',
  'hljs-selector-id': 'text-status-info',
  'hljs-attr': 'text-ink-100',
  'hljs-property': 'text-ink-100',
  'hljs-params': 'text-ink-100',
  'hljs-name': 'text-ink-100',
  'hljs-deletion': 'text-status-error',
  'hljs-emphasis': 'italic',
  'hljs-strong': 'font-semibold',
};

function tokenColorClasses(className: string | undefined): string {
  if (!className) return '';
  const mapped = new Set<string>();
  for (const token of className.split(/\s+/)) {
    const colorClass = TOKEN_COLOR_CLASSES[token];
    if (colorClass) mapped.add(colorClass);
  }
  return [...mapped].join(' ');
}

export default function RngitCodePreview({
  path,
  text,
  truncated,
}: Readonly<{ path: string; text: string; truncated?: boolean }>) {
  const { t } = useTranslation();
  const [highlighted, setHighlighted] = useState<{
    path: string;
    text: string;
    tokens: RngitHighlightToken[];
  } | null>(null);

  useEffect(() => {
    if (!rngitLanguageForPath(path)) return;
    let cancelled = false;
    void highlightRngitCode(path, text).then((tokens) => {
      if (!cancelled && tokens) setHighlighted({ path, text, tokens });
    });
    return () => {
      cancelled = true;
    };
  }, [path, text]);

  const tokens =
    highlighted?.path === path && highlighted.text === text ? highlighted.tokens : null;

  return (
    <pre className="rngit-code text-ink-200 max-h-72 overflow-auto text-xs whitespace-pre-wrap lg:max-h-none lg:min-h-0 lg:flex-1">
      {tokens
        ? tokens.map((token, index) =>
            token.className ? (
              <span
                key={index}
                className={`${token.className} ${tokenColorClasses(token.className)}`}
              >
                {token.text}
              </span>
            ) : (
              token.text
            ),
          )
        : text}
      {truncated ? `\n… (${t('rngit.truncated')})` : ''}
    </pre>
  );
}
