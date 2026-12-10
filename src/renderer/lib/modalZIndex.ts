/** Node detail modal — must sit above map panels (Leaflet panes ~650). */
export const Z_NODE_DETAIL_MODAL = 10_000;

/** Nested auth overlays opened from NodeDetailModal — must sit above the node modal. */
export const Z_NESTED_AUTH_OVERLAY = 10_001;

/** Instant tooltips (portal) — must sit above node/peer detail modals and nested auth. */
export const Z_INSTANT_TOOLTIP = 10_100;

/** Popup menus (portal): above detail modals and nested auth, below instant tooltips. */
export const Z_POPOVER_MENU = 10_050;

const TAILWIND_Z_RE = /\bz-(?:\[(\d+)\]|(\d+))\b/;

function readElementZIndex(el: HTMLElement): number | null {
  const inline = el.style.zIndex;
  if (inline && inline !== 'auto') {
    const parsed = Number.parseInt(inline, 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const computed = window.getComputedStyle(el).zIndex;
    if (computed && computed !== 'auto') {
      const parsed = Number.parseInt(computed, 10);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  if (typeof el.className === 'string' && el.className.includes('z-')) {
    const match = TAILWIND_Z_RE.exec(el.className);
    const raw = match?.[1] ?? match?.[2];
    if (raw) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function effectiveModalZIndex(modal: HTMLElement): number {
  let outerZ = 0;
  let cur: HTMLElement | null = modal;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const z = readElementZIndex(cur);
    if (z !== null) outerZ = z;
    cur = cur.parentElement;
  }
  return outerZ;
}

/**
 * Returns the visually topmost open `[aria-modal="true"]` element by comparing effective
 * root stacking z-index and breaking ties by later DOM document position.
 */
export function getTopmostAriaModal(root: ParentNode = document): HTMLElement | null {
  const modals = [...root.querySelectorAll<HTMLElement>('[aria-modal="true"]')];
  if (modals.length === 0) return null;
  let best = modals[0];
  let bestZ = effectiveModalZIndex(best);
  for (let i = 1; i < modals.length; i++) {
    const candidate = modals[i];
    const candidateZ = effectiveModalZIndex(candidate);
    if (
      candidateZ > bestZ ||
      (candidateZ === bestZ &&
        Boolean(best.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_FOLLOWING))
    ) {
      best = candidate;
      bestZ = candidateZ;
    }
  }
  return best;
}

/** True when `panel` is the visually topmost open `[aria-modal="true"]` dialog. */
export function isTopmostAriaModal(panel: HTMLElement | null): boolean {
  if (!panel) return true;
  const top = getTopmostAriaModal();
  return top === null || top === panel;
}
