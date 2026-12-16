import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import type { MeshcoreCompanionCliActions } from '../hooks/meshcore/useMeshcoreCompanionCli';
import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import type { MeshcoreCompanionCliResult } from '../lib/meshcore/meshcoreCompanionCli';
import { renderWithToast } from '../lib/testRenderHelpers';
import MeshcoreCompanionCliSection from './MeshcoreCompanionCliSection';

const REPLIES: Record<string, string> = {
  ver: 'v1.18.0 (Build: 15 Oct 2026)',
  board: 'Heltec V3',
  'get tz.offset': '> -7',
  'get af': '> 1.0',
  'get dutycycle': '> 50.0%',
  'get int.thresh': '> 0',
  'get cad': '> off',
  'get radio.rxgain': '> on',
  'get rxdelay': '> 0.0',
  'get agc.reset.interval': '> 0',
  'get txdelay': '> 0.5',
  'get direct.txdelay': '> 0.2',
  'get wifi.enabled': '> 1',
  'get wifi.ssid': '> HomeNet',
  'get wifi.pwd': '> hunter2',
  'get wifi.status': '> connected',
  'get wifi.ip': '> 192.168.1.40',
  'set af 2': 'OK',
  'set pin 123456': 'OK - reboot to apply',
};

function makeCli(
  overrides: Partial<MeshcoreCompanionCliActions> = {},
): MeshcoreCompanionCliActions {
  return {
    available: true,
    run: vi.fn((command: string): Promise<MeshcoreCompanionCliResult> => {
      const reply = REPLIES[command] ?? 'Unknown command';
      return Promise.resolve(
        reply === 'Unknown command' ? { kind: 'unsupported', reply } : { kind: 'ok', reply },
      );
    }),
    rebootAndReconnect: vi.fn(() => Promise.resolve()),
    powerOff: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

function openSection(): void {
  const details = document.querySelector('details');
  if (!details) throw new Error('details missing');
  details.open = true;
  fireEvent(details, new Event('toggle'));
}

describe('MeshcoreCompanionCliSection', () => {
  it('shows the firmware notice and skips reads on pre-v1.18 firmware', () => {
    const cli = makeCli({ available: false });
    renderWithToast(<MeshcoreCompanionCliSection cli={cli} disabled={false} />);
    openSection();
    expect(screen.getAllByText(/firmware v1\.18/i).length).toBeGreaterThan(0);
    expect(cli.run).not.toHaveBeenCalled();
  });

  it('loads settings lazily when opened', async () => {
    const cli = makeCli();
    renderWithToast(<MeshcoreCompanionCliSection cli={cli} disabled={false} />);
    expect(cli.run).not.toHaveBeenCalled();
    openSection();
    expect(await screen.findByDisplayValue('HomeNet')).toBeInTheDocument();
    expect(screen.getByText('Heltec V3')).toBeInTheDocument();
    expect(cli.run).not.toHaveBeenCalledWith('get wifi.pwd');
  });

  it('applies only edited fields in a group and flags reboot-required replies', async () => {
    const cli = makeCli();
    const onToast = vi.fn();
    renderWithToast(<MeshcoreCompanionCliSection cli={cli} disabled={false} onToast={onToast} />);
    openSection();
    const pin = await screen.findByLabelText(/bluetooth pin/i);
    fireEvent.change(pin, { target: { value: '123456' } });
    const deviceGroup = pin.closest('fieldset');
    if (!deviceGroup) throw new Error('fieldset missing');
    const apply = Array.from(deviceGroup.querySelectorAll('button')).find(
      (b) => b.textContent === 'Apply',
    );
    if (!apply) throw new Error('apply missing');
    fireEvent.click(apply);
    await waitFor(() => {
      expect(cli.run).toHaveBeenCalledWith('set pin 123456');
    });
    expect(cli.run).not.toHaveBeenCalledWith(expect.stringMatching(/^set tz\.offset/));
    expect(await screen.findByRole('status')).toBeInTheDocument();
    expect(onToast).toHaveBeenCalledWith(expect.any(String), 'success');
  });

  it('rejects an invalid PIN without sending it', async () => {
    const cli = makeCli();
    renderWithToast(<MeshcoreCompanionCliSection cli={cli} disabled={false} />);
    openSection();
    const pin = await screen.findByLabelText(/bluetooth pin/i);
    fireEvent.change(pin, { target: { value: '12' } });
    const deviceGroup = pin.closest('fieldset');
    const apply = Array.from(deviceGroup?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent === 'Apply',
    );
    if (!apply) throw new Error('apply missing');
    fireEvent.click(apply);
    await waitFor(() => {
      expect(pin).toHaveAttribute('aria-invalid', 'true');
    });
    expect(cli.run).not.toHaveBeenCalledWith('set pin 12');
  });

  it('keeps reboot disabled until the post-apply refresh finishes', async () => {
    let releaseRefresh: (() => void) | null = null;
    const base = makeCli();
    let applied = false;
    const cli = makeCli({
      run: vi.fn((command: string) => {
        if (command === 'set af 2') applied = true;
        if (applied && command === 'ver') {
          return new Promise<MeshcoreCompanionCliResult>((resolve) => {
            releaseRefresh = () => {
              resolve({ kind: 'ok', reply: REPLIES.ver });
            };
          });
        }
        return base.run(command);
      }),
    });
    renderWithToast(<MeshcoreCompanionCliSection cli={cli} disabled={false} />);
    openSection();
    await screen.findByDisplayValue('HomeNet');
    const af = screen.getByDisplayValue('1.0');
    fireEvent.change(af, { target: { value: '2' } });
    const apply = Array.from(af.closest('fieldset')?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent === 'Apply',
    );
    if (!apply) throw new Error('apply missing');
    fireEvent.click(apply);
    await waitFor(() => {
      expect(releaseRefresh).not.toBeNull();
    });
    expect(screen.getByRole('button', { name: 'Reboot and reconnect' })).toBeDisabled();
    (releaseRefresh as unknown as () => void)();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Reboot and reconnect' })).not.toBeDisabled();
    });
  });

  it('has no axe violations when loaded', async () => {
    const { container } = renderWithToast(
      <MeshcoreCompanionCliSection cli={makeCli()} disabled={false} />,
    );
    openSection();
    await screen.findByDisplayValue('HomeNet');
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('shows WADAMESH-native web settings instead of stock MeshCore v1.19 groups', async () => {
    const cli = makeCli({
      run: vi.fn((command: string): Promise<MeshcoreCompanionCliResult> => {
        if (command === 'ver') {
          return Promise.resolve({
            kind: 'ok',
            reply: 'wadamesh beta_112 (Build: 07-Dec-2026)',
          });
        }
        if (command === 'board') {
          return Promise.resolve({ kind: 'ok', reply: 'Elecrow ThinkNode M9' });
        }
        return Promise.resolve({ kind: 'unsupported', reply: 'Unknown command' });
      }),
    });
    renderWithToast(
      <MeshcoreCompanionCliSection
        cli={cli}
        disabled={false}
        radioKey="aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899"
      />,
    );
    openSection();
    expect(await screen.findByText('WADAMESH device settings')).toBeInTheDocument();
    expect(screen.queryByText('Message retries')).not.toBeInTheDocument();
    expect(screen.getByText('Device web console address')).toBeInTheDocument();
  });
});
