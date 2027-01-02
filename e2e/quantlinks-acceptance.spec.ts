// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Acceptance of quantlinks access: two real `netd` processes and the real app.
 *
 * QUANTLINKS_BIN           directory holding `netd` and `quantlinks-access`
 * MESH_PACKAGED_EXECUTABLE packaged app that bundles the quantlinks sidecar
 * QUANTLINKS_ACCEPTANCE=released  requires release binaries and a packaged app
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  _electron as electron,
  type ElectronApplication,
  expect,
  type Locator,
  type Page,
  test,
} from '@playwright/test';

import type { QuantlinksResult, QuantlinksStatus } from '../src/shared/quantlinks-types';
import {
  closeElectronApplication,
  disposeUserData,
  launchApp,
  navName,
  openSectionById,
  repoRoot,
} from './electronApp';
import {
  type Artifacts,
  artifactsIn,
  bytesUnder,
  cli,
  exe,
  filesUnder,
  freePort,
  holds,
  mockDaemon,
  NetworkPath,
  passphraseFile,
  QuantlinksClient,
  QuantlinksNode,
  sampleAudio,
  scratchDir,
  until,
} from './fixtures/quantlinks-network';

const binDir = process.env.QUANTLINKS_BIN;
const packaged = process.env.MESH_PACKAGED_EXECUTABLE;
const released = process.env.QUANTLINKS_ACCEPTANCE === 'released';
const MAILBOX = 'home';
const AUDIO_SECONDS = 32;
const SLOW = 400_000;

type Substitution = 'none' | 'daemon' | 'client';

class StepFailed extends Error {
  constructor(
    readonly step: number,
    cause: unknown,
  ) {
    super(`Step ${step} failed: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause,
    });
  }
}

async function step(number: number, title: string, body: () => Promise<void>): Promise<void> {
  await test.step(`${number}. ${title}`, async () => {
    try {
      await body();
    } catch (err) {
      throw new StepFailed(number, err);
    }
  });
}

interface Bridge {
  electronAPI: {
    db: { wasCreatedThisLaunch: () => Promise<boolean> };
    quantlinks: {
      call: (method: string, params: object) => Promise<QuantlinksResult<unknown>>;
    };
  };
}

class Laptop {
  private app: ElectronApplication | undefined;
  page!: Page;
  panel!: Locator;
  bundled = '';

  constructor(
    readonly profile: string,
    private readonly fake: boolean,
    private readonly limit: number,
  ) {}

  get application(): ElectronApplication {
    if (!this.app) throw new Error('mesh-client is not running');
    return this.app;
  }

  get state(): string {
    return path.join(this.profile, 'quantlinks');
  }

  async start(): Promise<void> {
    if (packaged) {
      const env = { ...process.env };
      delete env.VITE_DEV_SERVER_URL;
      const args = [`--user-data-dir=${this.profile}`];
      // OS-specific: see launchApp.
      if (process.platform === 'linux') args.push('--disable-setuid-sandbox');
      if (process.platform === 'darwin') args.push('--use-mock-keychain');
      const app = await electron.launch({
        executablePath: packaged,
        args,
        cwd: repoRoot,
        env: env as Record<string, string>,
      });
      this.app = app;
      const main = () => app.windows().find((page) => page.url().endsWith('/index.html'));
      await expect.poll(main, { timeout: 45_000 }).toBeDefined();
      this.page = main()!;
      const native = await app.evaluate(({ app: host }) => ({
        packaged: host.isPackaged,
        resources: process.resourcesPath,
      }));
      expect(native.packaged).toBe(true);
      this.bundled = path.join(
        native.resources,
        'quantlinks-sidecar',
        exe('mesh-client-quantlinks'),
      );
      const fresh = await this.page.evaluate(() =>
        (window as unknown as Bridge).electronAPI.db.wasCreatedThisLaunch(),
      );
      if (fresh) {
        const picker = this.page.getByRole('dialog', { name: 'Choose your protocols' });
        await picker.getByRole('button', { name: 'Skip setup' }).click({ timeout: 45_000 });
        await expect(picker).toBeHidden();
      }
    } else {
      const launched = await launchApp({ userDataDir: this.profile, retainUserData: true });
      this.app = launched.app;
      this.page = launched.page;
      this.bundled =
        process.env.MESH_CLIENT_QUANTLINKS_SIDECAR ??
        path.join(repoRoot, 'quantlinks-sidecar/target/debug', exe('mesh-client-quantlinks'));
    }
    expect(existsSync(this.bundled), `sidecar at ${this.bundled}`).toBe(true);
    this.page.setDefaultTimeout(this.limit * 1.5);
    if (this.fake) await installFakeBackend(this.application);
    await openSectionById(this.page, 'device');
    await this.page
      .getByRole('banner')
      .getByRole('tab', { name: navName('Administration') })
      .click();
    await this.page.getByTestId('quantlinks-section').locator('summary').first().click();
    this.panel = this.page.getByTestId('quantlinks-panel');
    await expect(this.panel).toBeVisible();
  }

  async stop(): Promise<void> {
    if (this.app) await closeElectronApplication(this.app);
    this.app = undefined;
  }

  button(name: string | RegExp): Locator {
    return this.panel.getByRole('button', { name, exact: true });
  }

  async fill(label: string, value: string): Promise<void> {
    await this.panel.getByLabel(label, { exact: true }).fill(value);
  }

  /** Answers the next native file dialog. */
  async choose(file: string): Promise<void> {
    await this.application.evaluate(({ dialog }, chosen) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [chosen] });
      dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: chosen });
    }, file);
  }

  attempt<T>(method: string, params: object = {}): Promise<QuantlinksResult<T>> {
    return this.page.evaluate(
      ([name, input]) => (window as unknown as Bridge).electronAPI.quantlinks.call(name, input),
      [method, params] as const,
    ) as Promise<QuantlinksResult<T>>;
  }

  async call<T>(method: string, params: object = {}): Promise<T> {
    const result = await this.attempt<T>(method, params);
    if (!result.ok) throw new Error(`${method} failed: ${result.code}`);
    return result.value;
  }
}

/** A test backend that reports a successful pairing without contacting any node. */
async function installFakeBackend(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    let paired = false;
    const status = () => ({
      application: 'ab'.repeat(48),
      presets: ['observe', 'receive', 'messaging', 'manage'],
      identity: { deviceId: null, fingerprint: null, mailbox: null, enrolled: false },
      grant: paired
        ? {
            id: 'cd'.repeat(24),
            node: 'ef'.repeat(48),
            expiresAt: 4_000_000_000,
            expired: false,
            revoked: false,
            remote: '127.0.0.1:9',
            epoch: 0,
            mailbox: 'home',
            rules: [],
          }
        : null,
    });
    const replies: Record<string, () => unknown> = {
      status,
      connect: () => ({ online: true, error: null, features: [], status: status() }),
      transfers: () => ({ transfers: [] }),
      operations: () => ({ operations: [] }),
      preset: () => ({ rules: [], arguments: ['interface-configure:interface'] }),
      pairRemote: () => ({ id: '12'.repeat(24), sas: '123456', label: 'fake', expiresAt: 0 }),
      pairPoll: () => {
        paired = true;
        return { approved: true, status: status() };
      },
    };
    ipcMain.removeHandler('quantlinks:call');
    ipcMain.handle('quantlinks:call', (_event, method: string) => ({
      ok: true,
      value: replies[method]?.() ?? {},
    }));
  });
}

/** A node whose owner console accepts commands without doing anything. */
class StandInNode extends QuantlinksNode {
  constructor(artifacts: Artifacts, root: string, dir: string) {
    super(artifacts, root, 'stand', dir);
  }

  override read(): Promise<string> {
    return Promise.resolve('');
  }
}

async function scenario(substitute: Substitution): Promise<void> {
  const artifacts = artifactsIn(binDir!);
  const real = substitute === 'none';
  const patience = real ? 60_000 : 15_000;
  const root = scratchDir();
  const profile = realpathSync(mkdtempSync(path.join(tmpdir(), 'mesh-e2e-')));
  const laptop = new Laptop(profile, substitute === 'client', patience);
  let home = new QuantlinksNode(artifacts, root, 'home');
  const away = new QuantlinksNode(artifacts, root, 'away');
  const clients: QuantlinksClient[] = [];
  const file = (name: string) => path.join(root, name);
  const client = (name: string) => {
    const made = new QuantlinksClient(laptop.bundled, file(name));
    clients.push(made);
    return made;
  };
  const identityHome = ['--home', file('owner')];
  const owner = [...identityHome, '--passphrase-file', passphraseFile(root, 'owner.pass')];
  const { wav, marker } = sampleAudio(AUDIO_SECONDS);
  const attachment = 'acceptance-field-recording.wav';
  const saved = file('saved.wav');
  let network: NetworkPath | undefined;
  let listen = '';
  let grant = '';
  let identity = '';
  let objectId = '';

  const connected = () =>
    expect(laptop.panel.getByText('Connected', { exact: true })).toBeVisible({
      timeout: patience,
    });

  try {
    await step(1, 'start real nodes and the real app', async () => {
      if (released) {
        expect(packaged, 'MESH_PACKAGED_EXECUTABLE').toBeTruthy();
        expect(path.resolve(binDir!).split(path.sep), 'use released binaries').not.toContain(
          'target',
        );
      }
      await Promise.all([home.create(), away.create()]);
      const [left, right] = [await freePort(), await freePort()];
      home.configure(left, right, away.endpoint);
      away.configure(right, left, home.endpoint);
      await Promise.all([home.boot(), away.boot()]);
      await Promise.all([home.linked(), away.linked()]);
      listen = `127.0.0.1:${await freePort()}`;
      await home.sign('remote-enable', listen);
      network = await NetworkPath.to(Number(listen.split(':')[1]));
      await laptop.start();
      // Only now is the mailbox identity created, on the owner's own device.
      await cli(
        artifacts,
        'identity-init',
        'owner',
        ...owner,
        '--mailbox',
        MAILBOX,
        '--host',
        home.endpoint,
      );
      await home.read(
        'identity-publish',
        ...identityHome,
        '--owner-passphrase-file',
        home.passphrase,
      );
      expect((await laptop.call<QuantlinksStatus>('status')).grant).toBeNull();
    });

    await step(2, 'pair the app and enroll this device', async () => {
      writeFileSync(
        file('invite.json'),
        await home.sign('invite', `quic://127.0.0.1:${network!.port}`),
      );
      if (substitute === 'daemon') {
        await home.stop();
        const stand = new StandInNode({ ...artifacts, netd: mockDaemon(root) }, root, home.dir);
        await stand.boot();
        home = stand;
      }
      await laptop.panel.getByLabel('Access level').selectOption('manage');
      await laptop.fill('Mailbox (leave empty for all)', MAILBOX);
      const shown = laptop.page.getByTestId('quantlinks-options');
      await expect(shown).toContainText('interface-configure');
      const options = (await shown.innerText()).trim().split(/\s+/);
      await laptop.choose(file('invite.json'));
      await laptop.button('Pair with a remote node').click();
      const code = await laptop.page.getByTestId('quantlinks-sas').innerText();
      const pairing = await laptop.page.getByTestId('quantlinks-pairing-id').innerText();
      if (real) expect(options).toContain(`object-list:mailbox:${MAILBOX}`);
      // The owner's approval must come from the node that holds this request.
      grant = await home.approve(pairing, options);
      expect(code).toMatch(/^\d{6}$/);

      await connected();
      const status = await laptop.call<QuantlinksStatus>('status');
      expect(status.grant?.id).toBe(grant);

      await laptop.fill('Device name', 'laptop');
      await laptop.choose(file('request.json'));
      await laptop.button('Save request to a file').click();
      const fingerprint = await laptop.page.getByTestId('quantlinks-fingerprint').innerText();
      const enrolled = JSON.parse(
        await cli(
          artifacts,
          'device-enroll',
          file('request.json'),
          '--fingerprint',
          fingerprint,
          ...owner,
        ),
      ) as { identity: string; devices: { device_id: string; node: boolean }[] };
      identity = enrolled.identity;
      expect(enrolled.devices.map((d) => [d.device_id, d.node])).toEqual([
        ['owner', false],
        ['laptop', false],
      ]);
      await home.read('identity-publish', ...identityHome);
      await laptop.button('Check enrollment').click();
      await expect(laptop.page.getByTestId('quantlinks-identity')).toContainText(
        'Enrolled as laptop',
      );
    });

    await step(3, 'read and configure an interface', async () => {
      await laptop.button('Interfaces').click();
      const row = laptop.page.getByTestId('quantlinks-resource').filter({ hasText: 'lan0' });
      await expect(row).toContainText('live_enabled');
      await laptop.button('Turn on: lan0').click();
      await expect(laptop.panel.getByText('Change applied.')).toBeVisible();
      await expect(laptop.button('Turn off: lan0')).toBeVisible();
      const witness = client('witness');
      await witness.pair(home, [
        'interface-read:interface',
        `object-list:mailbox:${MAILBOX}`,
        `object-transfer:mailbox:${MAILBOX}`,
      ]);
      const { resources } = await witness.call<{
        resources: { desired: { enabled: boolean }; observed: { live_enabled: boolean } }[];
      }>('listResources', { kind: 'interface' });
      expect(resources[0]?.desired.enabled).toBe(true);
      expect(resources[0]?.observed.live_enabled).toBe(true);
    });

    await step(4, 'a peer sends while the laptop is offline', async () => {
      await laptop.stop();
      const peer = client('peer');
      await peer.pair(away, [
        'directory-resolve:mailbox',
        `object-send:mailbox:${MAILBOX}`,
        `object-list:mailbox:${MAILBOX}`,
        `object-transfer:mailbox:${MAILBOX}`,
      ]);
      await until('directory on the peer node', () => peer.call('resolve', { target: identity }));
      writeFileSync(file(attachment), wav);
      const sent = await peer.call<{ objectId: string; node: string }>('send', {
        path: file(attachment),
        target: identity,
        identity,
      });
      objectId = sent.objectId;
      expect(sent.node).toBe(home.endpoint);
      await until(
        'delivery',
        async () =>
          (await away.delivery()).delivered.some(
            (d) => d.object_id === objectId && d.destination === home.endpoint,
          ),
        240_000,
      );
    });

    await step(5, 'the node stores only ciphertext', async () => {
      const access = path.join(home.dir, 'access');
      expect(bytesUnder(path.join(access, 'store', 'blobs'))).toBeGreaterThan(wav.length);
      expect(holds(home.dir, marker)).toBe(false);
      expect(holds(away.dir, marker)).toBe(false);
      expect(holds(access, Buffer.from(attachment))).toBe(false);
      const secret = readFileSync(path.join(laptop.state, 'device-content.key'));
      expect(holds(home.dir, secret.subarray(secret.length - 32))).toBe(false);
      expect(filesUnder(home.dir).filter((f) => /device-content|identity-root/.test(f))).toEqual(
        [],
      );
      // Reading through the node without an enrolled device key fails.
      const refused = await clients[0].attempt('inspect', { objectId, mailbox: MAILBOX });
      expect(refused.ok).toBe(false);
      // The laptop holds nothing of the object before it reconnects.
      expect(filesUnder(laptop.state).some((f) => f.endsWith('.part'))).toBe(false);
    });

    await step(6, 'resume an interrupted download and seek media', async () => {
      await laptop.start();
      await connected();
      await laptop.button('Show files').click();
      const object = laptop.page.getByTestId('quantlinks-object');
      await expect(object).toContainText('End-to-end encrypted');
      await object.getByRole('button', { name: /^Details/ }).click();
      await expect(object).toContainText(attachment);

      network!.rate = SLOW;
      await laptop.choose(saved);
      await laptop.button(`Save: ${attachment}`).click();
      const transfer = laptop.page.getByTestId('quantlinks-transfer');
      await expect(transfer).toHaveAttribute('data-state', 'running');
      const partial = path.join(laptop.state, 'transfers');
      const held = () =>
        filesUnder(partial)
          .filter((f) => f.endsWith('.part'))
          .reduce((sum, f) => sum + readFileSync(f).length, 0);
      await until('partial download', () => held() > 1_000_000);
      expect(existsSync(saved)).toBe(false);
      // Losing the node interrupts the transfer; the partial file survives.
      await home.stop();
      await laptop.stop();
      const kept = held();
      expect(kept).toBeLessThan(wav.length);
      expect(existsSync(saved)).toBe(false);

      network!.rate = 0;
      await home.boot();
      await laptop.start();
      await connected();
      const again = laptop.page.getByTestId('quantlinks-transfer');
      await expect(again).toHaveAttribute('data-state', 'paused');
      await laptop.button(`Resume: ${attachment}`).click();
      await expect(again).toHaveAttribute('data-state', 'done', { timeout: 120_000 });
      expect(Number(await again.getAttribute('data-resumed-from'))).toBeGreaterThan(500_000);
      expect(readFileSync(saved).equals(wav)).toBe(true);

      await laptop.button('Show files').click();
      await laptop.button(/^Details/).click();
      await laptop.button(`Preview: ${attachment}`).click();
      const media = laptop.page.getByTestId('quantlinks-media');
      await expect(media).toContainText('Streams only the parts you play.');
      const before = Number(await media.getAttribute('data-fetched'));
      await laptop.fill('Playback position', '20');
      await expect(media).toHaveAttribute('data-position', '20');
      await laptop.button('Play').click();
      await expect
        .poll(async () => Number(await media.getAttribute('data-position')), { timeout: 20_000 })
        .toBeGreaterThan(20);
      const after = Number(await media.getAttribute('data-fetched'));
      expect(after).toBeGreaterThan(before);
      expect(after).toBeLessThan(wav.length / 2);
      await laptop.button('Pause playback').click();
      await laptop.button(`Close: ${attachment}`).click();
      await laptop.button(`Remove: ${attachment}`).click();
    });

    await step(7, 'revocation stops access and survives restart', async () => {
      const ref = { objectId, mailbox: MAILBOX };
      const { handle } = await laptop.call<{ handle: number }>('mediaOpen', ref);
      await laptop.call('mediaRead', { handle, offset: 0, length: 1024 });
      const blocked = file('blocked.wav');
      network!.rate = SLOW;
      await laptop.choose(blocked);
      await laptop.button(`Save: ${attachment}`).click();
      const transfer = laptop.page.getByTestId('quantlinks-transfer');
      await expect(transfer).toHaveAttribute('data-state', 'running');
      const { transfers } = await laptop.call<{ transfers: { id: string }[] }>('transfers');

      const earlier = await home.epoch();
      // Keep the client's state from before it learned of the revocation.
      mkdirSync(file('unaware'));
      cpSync(laptop.state, file('unaware'), { recursive: true });
      await home.sign('revoke', grant);
      network!.rate = 0;
      const notice = laptop.panel.getByText(
        `The owner revoked this access (revocation ${earlier + 1})`,
      );
      await expect(notice).toBeVisible({ timeout: patience });
      await expect(laptop.button('Show files')).toBeHidden();
      await expect(transfer).toHaveAttribute('data-state', 'failed', { timeout: patience });
      expect(existsSync(blocked)).toBe(false);

      const refuses = async () => {
        for (const [method, params] of [
          ['listObjects', { mailbox: MAILBOX }],
          ['inspect', ref],
          ['mediaOpen', ref],
          ['listResources', { kind: 'interface' }],
        ] as const) {
          expect(await laptop.attempt(method, params), method).toEqual({
            ok: false,
            code: 'revoked',
          });
        }
      };
      expect((await laptop.attempt('mediaRead', { handle, offset: 4096, length: 1024 })).ok).toBe(
        false,
      );
      await refuses();

      await laptop.stop();
      await home.stop();

      // The client refuses on its own, with the node still down.
      const offline = new QuantlinksClient(laptop.bundled, laptop.state);
      clients.push(offline);
      const kept = await offline.call<QuantlinksStatus>('status');
      expect(kept.grant).toMatchObject({ revoked: true, epoch: earlier + 1 });
      expect(await offline.attempt('listObjects', { mailbox: MAILBOX })).toMatchObject({
        ok: false,
        code: 'revoked',
      });
      await offline.stop();

      await home.boot();
      expect(await home.epoch()).toBe(earlier + 1);
      // A client that never heard of it is refused by the restarted node.
      const stale = client('unaware');
      expect((await stale.call<QuantlinksStatus>('status')).grant?.revoked).toBe(false);
      expect(await stale.call('connect')).toMatchObject({ online: false, error: 'revoked' });
      await stale.stop();

      await laptop.start();
      await expect(
        laptop.panel.getByText(`The owner revoked this access (revocation ${earlier + 1})`),
      ).toBeVisible();
      await refuses();
      await laptop.call('resumeTransfer', { id: transfers[0].id });
      await expect(laptop.page.getByTestId('quantlinks-transfer')).toHaveAttribute(
        'data-state',
        'failed',
      );
      expect(existsSync(blocked)).toBe(false);
    });
  } catch (err) {
    if (real) {
      for (const node of [home, away]) {
        await test.info().attach(path.basename(node.log), { path: node.log });
      }
      if (laptop.page && !laptop.page.isClosed()) {
        await test
          .info()
          .attach('app', { body: await laptop.page.screenshot(), contentType: 'image/png' });
      }
    }
    throw err;
  } finally {
    await laptop.stop();
    await Promise.all([...clients.map((c) => c.stop()), home.stop(), away.stop()]);
    await network?.close();
    rmSync(root, { recursive: true, force: true });
    await disposeUserData(profile);
  }
}

test.describe('quantlinks acceptance', () => {
  test.skip(!binDir && !released, 'Set QUANTLINKS_BIN to a directory with quantlinks binaries.');

  test('two nodes and the app complete the scenario', async () => {
    test.setTimeout(600_000);
    await scenario('none');
  });

  for (const substitute of ['daemon', 'client'] as const) {
    test(`replacing the ${substitute} with a mock fails the scenario`, async () => {
      // OS-specific: the stand-in daemon is a shell wrapper around a Unix socket server.
      test.skip(substitute === 'daemon' && process.platform === 'win32', 'needs Unix sockets');
      test.setTimeout(180_000);
      let outcome: unknown;
      try {
        await scenario(substitute);
      } catch (err) {
        // catch-no-log-ok the failure is the expected outcome and is asserted below
        outcome = err;
      }
      expect(outcome).toBeInstanceOf(StepFailed);
      expect((outcome as StepFailed).step).toBe(2);
      expect((outcome as StepFailed).message).toContain(
        substitute === 'daemon' ? 'quantlinks-sas' : 'approve failed',
      );
    });
  }
});
