import type { InstantTooltipSide } from './instantTooltipPosition';

/** Stored title while the native attribute is removed to suppress OS tooltip delay. */
const INSTANT_TOOLTIP_STORED_ATTR = 'data-instant-tooltip-stored';

/** Set `data-tooltip-side="right"` on a container to open its tooltips beside the trigger. */
export function instantTooltipSide(host: Element): InstantTooltipSide {
  return host.closest('[data-tooltip-side="right"]') ? 'right' : 'auto';
}

export function findInstantTooltipHost(start: EventTarget | null): HTMLElement | null {
  if (!(start instanceof Element)) return null;
  if (start.closest('[data-instant-tooltip-managed]')) return null;
  if (start.closest('[data-no-instant-tooltip]')) return null;

  let el: Element | null = start;
  while (el && el !== document.documentElement) {
    if (el instanceof HTMLElement) {
      const title = el.getAttribute('title') ?? el.getAttribute(INSTANT_TOOLTIP_STORED_ATTR);
      if (title?.trim()) return el;
    }
    el = el.parentElement;
  }
  return null;
}

function restoreNativeTitle(host: HTMLElement): void {
  const stored = host.getAttribute(INSTANT_TOOLTIP_STORED_ATTR);
  if (stored !== null) {
    // Never clobber a fresher `title` written while the tooltip was open.
    if (host.getAttribute('title') === null) {
      host.setAttribute('title', stored);
    }
    host.removeAttribute(INSTANT_TOOLTIP_STORED_ATTR);
  }
}

export interface GlobalInstantTooltipCallbacks {
  onShow: (host: HTMLElement, text: string) => void;
  onHide: () => void;
  onReposition: (host: HTMLElement) => void;
}

/** Document-level delegation: instant tooltips for any element with a `title` attribute. */
export function attachGlobalInstantTooltipListeners(
  callbacks: GlobalInstantTooltipCallbacks,
): () => void {
  let activeHost: HTMLElement | null = null;
  let isMutatingTitle = false;

  const syncActiveHostTitle = (): void => {
    if (!activeHost || isMutatingTitle) return;
    const rawTitle = activeHost.getAttribute('title');
    const nextText = rawTitle?.trim() ?? '';
    if (!nextText) {
      // The app cleared or removed `title` while open; drop the stale snapshot rather than restoring it.
      activeHost.removeAttribute(INSTANT_TOOLTIP_STORED_ATTR);
      titleObserver.disconnect();
      activeHost = null;
      callbacks.onHide();
      return;
    }
    isMutatingTitle = true;
    try {
      activeHost.setAttribute(INSTANT_TOOLTIP_STORED_ATTR, rawTitle ?? nextText);
      activeHost.removeAttribute('title');
      titleObserver.takeRecords();
    } finally {
      isMutatingTitle = false;
    }
    callbacks.onShow(activeHost, nextText);
  };

  const titleObserver = new MutationObserver(() => {
    syncActiveHostTitle();
  });

  const hide = (): void => {
    if (activeHost) {
      const host = activeHost;
      const pendingRecords = titleObserver.takeRecords();
      titleObserver.disconnect();
      activeHost = null;
      if (pendingRecords.length > 0) {
        // External code mutated `title` synchronously before the microtask observer flushed;
        // preserve that newer DOM state instead of restoring the older stored snapshot.
        host.removeAttribute(INSTANT_TOOLTIP_STORED_ATTR);
      } else {
        restoreNativeTitle(host);
      }
    }
    callbacks.onHide();
  };

  const show = (host: HTMLElement): void => {
    if (activeHost === host) {
      if (titleObserver.takeRecords().length > 0) {
        syncActiveHostTitle();
      } else {
        callbacks.onReposition(host);
      }
      return;
    }
    hide();
    const rawTitle = host.getAttribute('title');
    const text = rawTitle?.trim();
    if (!text) return;
    host.setAttribute(INSTANT_TOOLTIP_STORED_ATTR, rawTitle ?? text);
    host.removeAttribute('title');
    activeHost = host;
    titleObserver.observe(host, { attributes: true, attributeFilter: ['title'] });
    callbacks.onShow(host, text);
  };

  const onMouseOver = (event: MouseEvent): void => {
    const host = findInstantTooltipHost(event.target);
    if (host) {
      show(host);
      return;
    }
    if (activeHost && !activeHost.contains(event.target as Node)) {
      hide();
    }
  };

  const shouldHideFromEvent = (event: MouseEvent | FocusEvent): boolean => {
    if (!activeHost) return false;
    const related = event.relatedTarget;
    if (related instanceof Node && activeHost.contains(related)) return false;
    return event.target === activeHost || activeHost.contains(event.target as Node);
  };

  const onMouseOut = (event: MouseEvent): void => {
    if (shouldHideFromEvent(event)) hide();
  };

  const onFocusIn = (event: FocusEvent): void => {
    const host = findInstantTooltipHost(event.target);
    if (host) show(host);
  };

  const onFocusOut = (event: FocusEvent): void => {
    if (shouldHideFromEvent(event)) hide();
  };

  const onReposition = (): void => {
    if (!activeHost) return;
    if (!activeHost.isConnected) {
      hide();
      return;
    }
    callbacks.onReposition(activeHost);
  };

  const onClick = (event: MouseEvent): void => {
    if (!activeHost) return;
    const target = event.target;
    if (target instanceof Node && (target === activeHost || activeHost.contains(target))) {
      hide();
    }
  };

  document.addEventListener('mouseover', onMouseOver, true);
  document.addEventListener('mouseout', onMouseOut, true);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', onFocusOut, true);
  document.addEventListener('click', onClick, true);
  window.addEventListener('scroll', onReposition, true);
  window.addEventListener('resize', onReposition);

  return () => {
    hide();
    document.removeEventListener('mouseover', onMouseOver, true);
    document.removeEventListener('mouseout', onMouseOut, true);
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('focusout', onFocusOut, true);
    document.removeEventListener('click', onClick, true);
    window.removeEventListener('scroll', onReposition, true);
    window.removeEventListener('resize', onReposition);
  };
}
