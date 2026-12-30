import { expect, test } from '@playwright/test';

import { launchApp, type LaunchedApp, openPanel, teardownApp } from './electronApp';
import { startMeshcoreRadio } from './fixtures/meshcore-radio';

let launched: LaunchedApp | undefined;
let radio: Awaited<ReturnType<typeof startMeshcoreRadio>> | undefined;

test.afterEach(async () => {
  if (launched) {
    launched.retainUserData = false;
    await teardownApp(launched);
    launched = undefined;
  }
  if (radio) {
    await radio.close();
    radio = undefined;
  }
});

test('MeshCore Discover local mesh retunes a profile and restores the radio', async () => {
  test.setTimeout(120_000);
  radio = await startMeshcoreRadio();
  launched = await launchApp();
  const page = launched.page;

  await page.getByRole('radio', { name: 'Switch to MeshCore' }).click();
  await openPanel(page, 'Device', 'Connection');
  await page.getByRole('radio', { name: 'TCP/IP', exact: true }).click();
  await page.locator('#connection-meshcore-tcp-host').fill('127.0.0.1');
  await page.locator('#connection-meshcore-tcp-port').fill(String(radio.port));
  await page.locator('[data-setting-anchor="connection.radio.connect"]').click();

  await openPanel(page, 'Device', 'Radio');
  const panel = page.getByTestId('local-mesh-discovery-meshcore');
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Clear' }).click();
  await panel.getByRole('checkbox', { name: /^USA 910\.525/ }).check();
  await panel.getByLabel('Dwell per profile').selectOption('5');
  const discover = panel.getByRole('button', { name: 'Discover local mesh' });
  await expect(panel.getByText('1 selected')).toBeVisible();
  await expect(discover).toBeEnabled({ timeout: 20_000 });

  const setRadioBefore = radio.commands.filter((command) => command === 11).length;
  await discover.click();
  await expect(panel.getByText('Scanning 1/1: USA')).toBeVisible();
  await expect(panel.getByTestId('local-mesh-discovery-results')).toBeVisible({
    timeout: 15_000,
  });
  await expect(panel.getByText('Scan complete.')).toBeVisible();
  await expect(panel.getByTestId('local-discovery-result-meshcore_usa')).toContainText(
    'No packets heard',
  );
  // One apply for the selected profile and one restore of the original snapshot.
  expect(radio.commands.filter((command) => command === 11).length).toBe(setRadioBefore + 2);
  expect(launched.crashed).toBe(false);
});
