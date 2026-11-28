/**
 * Full-screen layers stay inside the safe area. The iOS WebView runs edge to edge, so a desktop
 * `fixed inset-0` overlay starts under the status bar / Dynamic Island, and on the folded iPhone Duo
 * it runs under the 84 pt system side column. The insets below are the ones the iOS smoke probe
 * (MeshSmokeProbe.swift) recorded for each device; CDP applies them as real env(safe-area-inset-*).
 *
 * Covers the shapes mobileShell.css handles: the first-run dialog (dim on a child), a self-dimmed
 * overlay, a card taller than the safe area, the Log panel drawer, and right / bottom anchored
 * layers (toasts, the lazy-load error strip).
 */
import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test';

import { bootApp, type Harness, startHarness, unexpectedErrors } from './harness';

interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface Device {
  name: string;
  width: number;
  height: number;
  insets: Insets;
  occlusions: { left: number; top: number; right: number; bottom: number }[];
}

const DEVICES: Device[] = [
  // iPhone 11 Pro portrait (smoke probe: 375x812, insets 44/0/34/0).
  {
    name: 'iPhone portrait',
    width: 375,
    height: 812,
    insets: { top: 44, right: 0, bottom: 34, left: 0 },
    occlusions: [],
  },
  // iPhone Duo folded, outer display (smoke probe: 466x678, insets 0/84/34/0).
  {
    name: 'iPhone Duo folded',
    width: 466,
    height: 678,
    insets: { top: 0, right: 84, bottom: 34, left: 0 },
    occlusions: [{ left: 396, top: 10, right: 456, bottom: 120 }],
  },
];

let h: Harness;

test.beforeAll(async () => {
  h = await startHarness();
});

test.afterAll(async () => {
  await h.close();
});

async function open(
  browser: Browser,
  d: Device,
  skipSetup: boolean,
): Promise<{ context: BrowserContext; page: Page; pageErrors: string[] }> {
  const context = await browser.newContext({
    viewport: { width: d.width, height: d.height },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: d.insets });
  await page.addInitScript((occlusions) => {
    localStorage.setItem(
      'mesh-mobile:web-device-geometry',
      JSON.stringify({ folds: [], occlusions }),
    );
  }, d.occlusions);
  const boot = await bootApp(page, h, { skipSetup });
  return { context, page, pageErrors: boot.pageErrors };
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function expectInsideSafeArea(box: Box, d: Device, label: string): void {
  const safe = {
    left: d.insets.left,
    top: d.insets.top,
    right: d.width - d.insets.right,
    bottom: d.height - d.insets.bottom,
  };
  expect.soft(box.left, `${label} left`).toBeGreaterThanOrEqual(safe.left - 0.5);
  expect.soft(box.top, `${label} top`).toBeGreaterThanOrEqual(safe.top - 0.5);
  expect.soft(box.right, `${label} right`).toBeLessThanOrEqual(safe.right + 0.5);
  expect.soft(box.bottom, `${label} bottom`).toBeLessThanOrEqual(safe.bottom + 0.5);
}

function expectWholeScreen(box: Box, d: Device, label: string): void {
  expect.soft(box, label).toEqual({ left: 0, top: 0, right: d.width, bottom: d.height });
}

/** Rect of an element, with nothing scrolled (a measuring script never scrolls). */
async function rect(page: Page, selector: string): Promise<Box> {
  return page
    .locator(selector)
    .first()
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    });
}

/**
 * Mounts desktop class strings copied from src/renderer (so the built stylesheet has every class)
 * into the page, outside React, and returns once laid out.
 */
async function mountFixture(page: Page, html: string): Promise<void> {
  await page.evaluate((markup) => {
    const host = document.createElement('div');
    host.setAttribute('data-e2e-fixture', '');
    host.innerHTML = markup;
    document.body.append(host);
  }, html);
}

for (const d of DEVICES) {
  test(`${d.name}: the first-run dialog keeps clear of the system areas`, async ({ browser }) => {
    const { context, page, pageErrors } = await open(browser, d, false);
    const dialog = page.getByRole('dialog').filter({ hasText: /choose your protocols/i });
    await expect(dialog).toBeVisible();
    const overlay = dialog.locator('xpath=..');
    const overlayBox = await overlay.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    });
    expectWholeScreen(overlayBox, d, 'overlay');
    // The dim is the overlay's first child and still covers the status bar and the side column.
    const dimBox = await overlay.evaluate((el) => {
      const r = (el.firstElementChild as HTMLElement).getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    });
    expectWholeScreen(dimBox, d, 'dim');
    const cardBox = await dialog.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    });
    expectInsideSafeArea(cardBox, d, 'card');
    // Its own padding (p-4) still applies inside the safe area.
    expect.soft(cardBox.top).toBeGreaterThanOrEqual(d.insets.top + 16 - 0.5);
    expect.soft(cardBox.right).toBeLessThanOrEqual(d.width - d.insets.right - 16 + 0.5);
    for (const name of [/skip setup/i, /continue/i]) {
      const b = await dialog.getByRole('button', { name }).evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          hit: el.contains(hit),
        };
      });
      expect.soft(b.hit, `${String(name)} is the element at its centre`).toBe(true);
      expectInsideSafeArea(b, d, String(name));
    }
    await page.screenshot({ path: test.info().outputPath(`first-run-${d.width}.png`) });
    await dialog.getByRole('button', { name: /skip setup/i }).click();
    await expect(dialog).toBeHidden();
    expect(unexpectedErrors(pageErrors)).toEqual([]);
    await context.close();
  });

  test(`${d.name}: self-dimmed overlays, tall cards, drawers and edge layers`, async ({
    browser,
  }) => {
    const { context, page, pageErrors } = await open(browser, d, true);
    await expect(page.locator('[data-app-shell]')).toBeVisible();
    // Self-dimmed overlay (TeamRosterPanel.tsx and four siblings), with a card taller than the
    // safe area under its 90vh cap.
    await mountFixture(
      page,
      `<div id="fx-self" class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
         <div id="fx-tall" class="bg-deep-black border-ink-700 flex max-h-[90vh] w-full max-w-lg flex-col overflow-y-auto border">
           <div style="height:2000px">tall</div>
         </div>
       </div>`,
    );
    expectWholeScreen(await rect(page, '#fx-self'), d, 'self-dim overlay');
    const selfDim = await page.locator('#fx-self').evaluate((el) => {
      const s = getComputedStyle(el);
      return { clip: s.backgroundClip, color: s.backgroundColor };
    });
    expect.soft(selfDim.clip).toBe('border-box');
    expect.soft(selfDim.color).not.toBe('rgba(0, 0, 0, 0)');
    const tall = await rect(page, '#fx-tall');
    expectInsideSafeArea(tall, d, 'tall card');
    expect.soft(tall.left).toBeGreaterThanOrEqual(d.insets.left + 16 - 0.5);
    await page.locator('#fx-self').evaluate((el) => {
      el.remove();
    });

    // A card with no height cap of its own (TeamContactEditorDialog and its siblings) that is
    // taller than the space left (the keyboard was up on the folded Duo): it stays inside the safe
    // area and scrolls inside, so its buttons can be reached instead of spilling below its border.
    await mountFixture(
      page,
      `<div id="fx-uncapped" class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
         <div id="fx-uncapped-card" role="dialog" class="bg-deep-black border-ink-700 w-full max-w-md border p-4">
           <div style="height:2000px">fields</div>
           <button id="fx-uncapped-save" type="button">Save</button>
         </div>
       </div>`,
    );
    const uncapped = await rect(page, '#fx-uncapped-card');
    expectInsideSafeArea(uncapped, d, 'uncapped card');
    const scrolls = await page.locator('#fx-uncapped-card').evaluate((el) => ({
      overflowY: getComputedStyle(el).overflowY,
      scrollable: el.scrollHeight > el.clientHeight + 1,
    }));
    expect.soft(scrolls, 'uncapped card scrolls inside').toEqual({
      overflowY: 'auto',
      scrollable: true,
    });
    await page.locator('#fx-uncapped-save').scrollIntoViewIfNeeded();
    const save = await rect(page, '#fx-uncapped-save');
    expect
      .soft(save.bottom, 'Save reachable inside the card')
      .toBeLessThanOrEqual(uncapped.bottom + 0.5);
    await page.locator('#fx-uncapped').evaluate((el) => {
      el.remove();
    });

    // ConfirmModal (51 callers): dim child, card with mx-4, no padding on the overlay.
    await mountFixture(
      page,
      `<div id="fx-confirm" class="fixed inset-0 z-50 flex items-center justify-center">
         <button id="fx-confirm-dim" type="button" aria-label="Close" class="absolute inset-0 cursor-pointer border-0 bg-black/60 p-0 backdrop-blur-sm"></button>
         <div id="fx-confirm-card" role="alertdialog" class="bg-deep-black rounded-modal shadow-level-3 border-ink-600 relative mx-4 w-full max-w-sm space-y-4 border p-6">Card</div>
       </div>`,
    );
    expectWholeScreen(await rect(page, '#fx-confirm'), d, 'confirm overlay');
    expectWholeScreen(await rect(page, '#fx-confirm-dim'), d, 'confirm dim');
    expectInsideSafeArea(await rect(page, '#fx-confirm-card'), d, 'confirm card');
    await page.locator('#fx-confirm').evaluate((el) => {
      el.remove();
    });

    // Bottom sheet whose card already pads for the home indicator (PanelLauncher.tsx, sheet
    // variant): it still reaches the bottom edge, and the inset is not added twice.
    await mountFixture(
      page,
      `<div id="fx-sheet" class="fixed inset-0 flex justify-center items-end">
         <button id="fx-sheet-dim" type="button" aria-label="Close" class="bg-app-bg/70 absolute inset-0 cursor-default border-0 p-0"></button>
         <div id="fx-sheet-card" role="dialog" class="border-secondary-dark bg-deep-black shadow-level-3 relative flex w-full flex-col overflow-hidden border outline-none max-h-[85vh] rounded-t-xl border-b-0 pb-[env(safe-area-inset-bottom)]"><div style="height:2000px;flex:none">rows</div></div>
       </div>`,
    );
    expectWholeScreen(await rect(page, '#fx-sheet-dim'), d, 'sheet dim');
    const sheet = await rect(page, '#fx-sheet-card');
    expect.soft(sheet.bottom, 'sheet reaches the bottom edge').toBe(d.height);
    expect.soft(sheet.right, 'sheet right').toBeLessThanOrEqual(d.width - d.insets.right + 0.5);
    const sheetPad = await page
      .locator('#fx-sheet-card')
      .evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom));
    expect.soft(sheetPad, 'sheet pads once for the home indicator').toBe(d.insets.bottom);
    // Its desktop cap (85vh) still applies where it fits below the status bar.
    const capped = Math.min(0.85 * d.height, d.height - d.insets.top);
    expect.soft(sheet.bottom - sheet.top, 'sheet keeps its 85vh cap').toBeCloseTo(capped, 0);
    await page.locator('#fx-sheet').evaluate((el) => {
      el.remove();
    });

    // Log panel drawer (LogPanel.tsx, overlay mode).
    await mountFixture(
      page,
      `<div id="fx-drawer" class="bg-deep-black border-ink-700 fixed inset-y-0 right-0 z-[1100] flex min-h-0 w-full max-w-md flex-col border-l">
         <div id="fx-drawer-head" class="flex items-center justify-between p-2"><span>Log</span><button type="button" aria-label="Close log">x</button></div>
         <div id="fx-drawer-body" class="min-h-0 flex-1">body</div>
       </div>`,
    );
    const drawer = await rect(page, '#fx-drawer');
    expect.soft(drawer.top, 'drawer top').toBe(0);
    expect.soft(drawer.bottom, 'drawer bottom').toBe(d.height);
    expectInsideSafeArea(await rect(page, '#fx-drawer-head'), d, 'drawer header');
    expectInsideSafeArea(await rect(page, '#fx-drawer-body'), d, 'drawer body');
    await page.locator('#fx-drawer').evaluate((el) => {
      el.remove();
    });

    // Right / bottom anchored layers: the toast stack and the lazy-load error strip.
    await mountFixture(
      page,
      `<div id="fx-toasts" class="pointer-events-none fixed right-4 bottom-[calc(var(--shell-bottom-chrome,0px)+0.75rem)] z-50 flex flex-col gap-2"><div>Toast</div></div>
       <div id="fx-strip" class="fixed right-3 bottom-3 z-50 max-w-sm rounded-lg">Strip</div>`,
    );
    const toasts = await rect(page, '#fx-toasts');
    expect
      .soft(toasts.right, 'toasts right')
      .toBeLessThanOrEqual(d.width - d.insets.right - 16 + 0.5);
    const strip = await rect(page, '#fx-strip');
    expectInsideSafeArea(strip, d, 'error strip');
    await page.locator('[data-e2e-fixture]').evaluateAll((els) => {
      els.forEach((e) => {
        e.remove();
      });
    });

    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
    expect(unexpectedErrors(pageErrors)).toEqual([]);
    await context.close();
  });
}
