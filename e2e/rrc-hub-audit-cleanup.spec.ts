import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { launchApp, openAppTab, revealSettingInPage, teardownApp } from './electronApp';

test.describe('RRC hub audit cleanup', () => {
  test('deletes only the RRC hub moderation audit through App storage cleanup', async () => {
    const launched = await launchApp();
    const storageDir = path.join(launched.userDataDir, 'reticulum', 'storage');
    const auditPath = path.join(storageDir, 'rrc_hub_audit.json');
    const hubStatePath = path.join(storageDir, 'rrc_hub.json');
    fs.mkdirSync(storageDir, { recursive: true });
    fs.writeFileSync(auditPath, '{"version":1,"entries":[{"id":1}]}');
    fs.writeFileSync(hubStatePath, '{"version":2,"config":{},"rooms":{}}');
    try {
      const { page } = launched;
      await openAppTab(page);
      await revealSettingInPage(page, 'app.storageCleanup.clean');
      const rrcAudit = page.getByRole('checkbox', {
        name: 'Include RRC hub moderation audit log (optional) in storage cleanup',
      });
      await expect(rrcAudit).toBeVisible();
      await expect(rrcAudit).not.toBeChecked();
      await rrcAudit.check();
      await page.getByRole('button', { name: 'Clean up selected' }).click();
      await expect(page.getByText('Clean up selected files?')).toBeVisible();
      await page.getByRole('button', { name: 'Delete selected' }).click();
      await expect.poll(() => fs.existsSync(auditPath)).toBe(false);
      expect(fs.existsSync(hubStatePath)).toBe(true);
    } finally {
      await teardownApp(launched);
    }
  });
});
