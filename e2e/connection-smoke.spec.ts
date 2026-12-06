import { expect, type Page, test } from '@playwright/test';

import { launchApp, type LaunchedApp, openPanel, teardownApp } from './electronApp';
import { startMeshcoreRadio } from './fixtures/meshcore-radio';
import { startMeshtasticTcpRadio } from './fixtures/meshtastic-tcp-radio';

/**
 * Connection smoke: real Electron main + renderer reconnect path against a fake TCP radio.
 * Covers connect, an unexpected drop with the attempt counter, same-port restart recovery, and a
 * clean manual disconnect. Path-gated PR job: `.github/workflows/e2e.yaml` (connection-smoke).
 *
 * Registered protocols reachable over a local TCP fixture: Meshtastic and MeshCore. MeshCom and
 * Reticulum have no TCP fake here (see `e2e/fixtures/README.md`).
 */

interface FakeRadio {
  readonly acceptedConnections: number;
  readonly openConnections: number;
  stopListening: () => Promise<void>;
  resumeListening: () => Promise<void>;
  close: () => Promise<void>;
}

interface Scenario {
  protocol: 'meshtastic' | 'meshcore';
  start: () => Promise<{ radio: FakeRadio; connect: (page: Page) => Promise<void> }>;
}

const SCENARIOS: readonly Scenario[] = [
  {
    protocol: 'meshtastic',
    start: async () => {
      const radio = await startMeshtasticTcpRadio();
      return {
        radio,
        connect: async (page) => {
          await page.getByRole('radio', { name: 'Switch to Meshtastic' }).click();
          await openPanel(page, 'Device', 'Connection');
          await page.getByRole('radio', { name: 'WiFi/TCP (fast)', exact: true }).click();
          await page.locator('#connection-meshtastic-tcp-host').fill(radio.address);
          await page.locator('[data-setting-anchor="connection.radio.connect"]').click();
        },
      };
    },
  },
  {
    protocol: 'meshcore',
    start: async () => {
      const radio = await startMeshcoreRadio();
      return {
        radio,
        connect: async (page) => {
          await page.getByRole('radio', { name: 'Switch to MeshCore' }).click();
          await openPanel(page, 'Device', 'Connection');
          await page.getByRole('radio', { name: 'TCP/IP', exact: true }).click();
          await page.locator('#connection-meshcore-tcp-host').fill('127.0.0.1');
          await page.locator('#connection-meshcore-tcp-port').fill(String(radio.port));
          await page.locator('[data-setting-anchor="connection.radio.connect"]').click();
          // Let the init burst finish (chats synced): before that MeshCore TCP defers reconnect
          // on a peer FIN by design, which is not the steady-state drop this smoke covers.
          await openPanel(page, 'Chat');
          await expect(page.getByRole('button', { name: 'Zulu', exact: true })).toBeVisible({
            timeout: 60_000,
          });
          // The fake never answers the self-telemetry probe, so the init burst only settles after
          // its timeout; a drop before that is deferred by design. No UI signal marks the end.
          await page.waitForTimeout(25_000);
          await openPanel(page, 'Device', 'Connection');
        },
      };
    },
  },
];

/** Header/tile reconnect copy: "Reconnecting… attempt 2/5" or "Reconnecting · attempt 2 of 5". */
const RECONNECT_COUNTER = /Reconnecting.*attempt \d+\s*(of|\/)\s*\d+/i;

/** Connected view: the "Radio Connection" panel with its Disconnect button. */
async function expectConnected(page: Page, timeout = 60_000): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Radio Connection' })).toBeVisible({ timeout });
  await expect(page.getByRole('button', { name: 'Disconnect', exact: true })).toBeVisible();
}

let launched: LaunchedApp | undefined;
let radio: FakeRadio | undefined;

test.afterEach(async () => {
  const app = launched;
  const fakeRadio = radio;
  launched = undefined;
  radio = undefined;
  try {
    if (app) {
      app.retainUserData = false;
      await teardownApp(app);
    }
  } finally {
    if (fakeRadio) await fakeRadio.close();
  }
});

for (const scenario of SCENARIOS) {
  test.describe(`${scenario.protocol} TCP connection smoke`, () => {
    test('drops, shows the attempt counter, and recovers after a same-port restart', async () => {
      test.setTimeout(240_000);
      const started = await scenario.start();
      radio = started.radio;
      launched = await launchApp();
      const { page } = launched;

      await started.connect(page);
      await expectConnected(page);
      const connectionsBeforeDrop = radio.acceptedConnections;
      expect(connectionsBeforeDrop).toBeGreaterThan(0);

      // Radio goes away: clients dropped and the port refuses connections, like a power cycle.
      await radio.stopListening();
      await expect(page.getByText(RECONNECT_COUNTER).first()).toBeVisible({ timeout: 90_000 });

      // Same port comes back: the app must reconnect on its own, without user action.
      await radio.resumeListening();
      await expectConnected(page, 120_000);
      await expect
        .poll(() => radio!.acceptedConnections, { timeout: 30_000 })
        .toBeGreaterThan(connectionsBeforeDrop);
      await expect(page.getByText(RECONNECT_COUNTER)).toHaveCount(0);
    });

    test('a manual disconnect stays disconnected (no automatic reconnect)', async () => {
      test.setTimeout(120_000);
      const started = await scenario.start();
      radio = started.radio;
      launched = await launchApp();
      const { page } = launched;

      await started.connect(page);
      await expectConnected(page);

      await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
      await expect(page.locator('[data-setting-anchor="connection.radio.connect"]')).toBeVisible({
        timeout: 30_000,
      });
      await expect.poll(() => radio!.openConnections, { timeout: 15_000 }).toBe(0);

      // A negative assertion needs a fixed window: longer than the first reconnect backoff.
      const connectionsAtDisconnect = radio.acceptedConnections;
      await page.waitForTimeout(12_000);
      expect(radio.acceptedConnections).toBe(connectionsAtDisconnect);
      await expect(page.getByRole('button', { name: 'Disconnect', exact: true })).toHaveCount(0);
    });
  });
}
