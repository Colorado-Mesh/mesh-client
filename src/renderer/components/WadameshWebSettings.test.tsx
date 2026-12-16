// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { renderWithToast } from '@/renderer/lib/testRenderHelpers';
import type {
  WadameshWebSettingsRequest,
  WadameshWebSettingsResponse,
} from '@/shared/wadameshWebSettings';

import { WadameshWebSettings } from './WadameshWebSettings';

const CONSOLE_URL = 'http://192.168.1.193:8765/';
const CATS = {
  dev: 'ThinkNode M9',
  g: [{ t: 'Radio', c: [{ id: 3, l: 'Display', e: 'display' }] }],
};
const VIEW = {
  view: { ti: 'Display', p: '-', n: 2 },
  items: [
    { i: 0, k: 'switch' as const, t: 'Display brightness', v: 0 },
    { i: 1, k: 'field' as const, t: 'Radio name', v: 'M9', ml: 24 },
  ],
};

function makeRequestHandler(overrides?: {
  run?: (
    request: Extract<WadameshWebSettingsRequest, { op: 'run' }>,
  ) => Promise<WadameshWebSettingsResponse> | WadameshWebSettingsResponse;
}) {
  return vi.fn(
    (
      _url: string,
      _clientId: string,
      request: WadameshWebSettingsRequest,
    ): Promise<WadameshWebSettingsResponse> => {
      if (request.op === 'cats') {
        return Promise.resolve({ ok: true, kind: 'cats', data: CATS });
      }
      if (request.op === 'view') {
        return Promise.resolve({ ok: true, kind: 'view', data: VIEW });
      }
      if (request.op === 'run') {
        if (overrides?.run) return Promise.resolve(overrides.run(request));
        return Promise.resolve({ ok: true, kind: 'run', data: { kind: 'done' } });
      }
      if (request.op === 'clr') return Promise.resolve({ ok: true, kind: 'clr' });
      if (request.op === 'close') return Promise.resolve({ ok: true, kind: 'close' });
      return Promise.resolve({ ok: false, error: 'unexpected request' });
    },
  );
}

describe('WadameshWebSettings', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(window.electronAPI.db.wadameshWebSettingsConnect).mockReset();
    vi.mocked(window.electronAPI.db.wadameshWebSettingsCode).mockReset();
    vi.mocked(window.electronAPI.db.wadameshWebSettingsRequest).mockReset();
  });

  it('loads WADAMESH pages and stages edits through the save request', async () => {
    vi.mocked(window.electronAPI.db.wadameshWebSettingsConnect).mockResolvedValue({
      ok: true,
      status: 'ok',
      url: CONSOLE_URL,
    });
    const request = makeRequestHandler();
    vi.mocked(window.electronAPI.db.wadameshWebSettingsRequest).mockImplementation(request);
    const onToast = vi.fn();
    const { container } = renderWithToast(
      <WadameshWebSettings
        consoleUrl={CONSOLE_URL}
        radioName="M9"
        disabled={false}
        onToast={onToast}
      />,
    );

    expect(await screen.findByText('Display brightness')).toBeInTheDocument();
    expect(screen.getByText('Device: ThinkNode M9')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.change(screen.getByLabelText('Radio name'), {
      target: { value: 'M9 Repeater' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(
        CONSOLE_URL,
        expect.any(String),
        expect.objectContaining({
          op: 'run',
          index: -1,
          changes: expect.arrayContaining([
            { index: 0, value: '1' },
            { index: 1, value: 'M9 Repeater' },
          ]),
        }),
      );
    });
    expect(onToast).toHaveBeenCalledWith('Device settings saved.', 'success');

    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('supports device approval waiting and the 6-digit code fallback', async () => {
    vi.mocked(window.electronAPI.db.wadameshWebSettingsConnect).mockResolvedValue({
      ok: false,
      status: 'waiting',
      url: CONSOLE_URL,
    });
    vi.mocked(window.electronAPI.db.wadameshWebSettingsCode).mockResolvedValue({
      ok: true,
      status: 'ok',
      url: CONSOLE_URL,
    });
    const request = makeRequestHandler();
    vi.mocked(window.electronAPI.db.wadameshWebSettingsRequest).mockImplementation(request);
    renderWithToast(<WadameshWebSettings consoleUrl={CONSOLE_URL} disabled={false} />);

    expect(await screen.findByText(/Approve Mesh Client on the device screen/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('6-digit device code'), {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Use code' }));
    await waitFor(() => {
      expect(window.electronAPI.db.wadameshWebSettingsCode).toHaveBeenCalledWith(
        CONSOLE_URL,
        expect.any(String),
        '123456',
      );
    });
    expect(await screen.findByText('Display brightness')).toBeInTheDocument();
  });

  it('asks locally to confirm before repeating a device-confirmed run', async () => {
    vi.mocked(window.electronAPI.db.wadameshWebSettingsConnect).mockResolvedValue({
      ok: true,
      status: 'ok',
      url: CONSOLE_URL,
    });
    let runCount = 0;
    const request = makeRequestHandler({
      run: () => {
        runCount += 1;
        if (runCount === 1) {
          return {
            ok: true,
            kind: 'run',
            data: { kind: 'confirm', message: 'Apply restart?', applied: false },
          };
        }
        return { ok: true, kind: 'run', data: { kind: 'done' } };
      },
    });
    vi.mocked(window.electronAPI.db.wadameshWebSettingsRequest).mockImplementation(request);
    const onToast = vi.fn();
    renderWithToast(
      <WadameshWebSettings consoleUrl={CONSOLE_URL} disabled={false} onToast={onToast} />,
    );

    fireEvent.click(await screen.findByRole('switch'));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('Apply restart?');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(onToast).toHaveBeenCalledWith('Device settings saved.', 'success');
    });
    expect(request).toHaveBeenCalledWith(
      CONSOLE_URL,
      expect.any(String),
      expect.objectContaining({ op: 'run', confirm: true, index: -1 }),
    );
  });

  it('shows an address field when no WADAMESH console URL is known', async () => {
    vi.mocked(window.electronAPI.db.wadameshWebSettingsConnect).mockResolvedValue({
      ok: true,
      status: 'ok',
      url: CONSOLE_URL,
    });
    const request = makeRequestHandler();
    vi.mocked(window.electronAPI.db.wadameshWebSettingsRequest).mockImplementation(request);
    renderWithToast(<WadameshWebSettings disabled={false} />);

    const address = screen.getByLabelText('Device web console address');
    fireEvent.change(address, { target: { value: CONSOLE_URL } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => {
      expect(window.electronAPI.db.wadameshWebSettingsConnect).toHaveBeenCalledWith(
        CONSOLE_URL,
        expect.any(String),
      );
    });
    expect(await screen.findByText('Display brightness')).toBeInTheDocument();
  });
});
