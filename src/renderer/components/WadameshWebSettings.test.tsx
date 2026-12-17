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

const CONSOLE_URL = 'https://192.168.1.193:8765/';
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
        radioKey="aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899"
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
    const runCalls = () =>
      request.mock.calls
        .map((call) => call[2])
        .filter((op): op is Extract<WadameshWebSettingsRequest, { op: 'run' }> => op.op === 'run');
    const firstRun = runCalls()[0];
    expect(firstRun).toMatchObject({ op: 'run', confirm: false, index: -1 });
    expect(firstRun?.changes).toEqual([{ index: 0, value: '1' }]);
    expect(runCalls().some((op) => op.confirm)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(onToast).toHaveBeenCalledWith('Device settings saved.', 'success');
    });
    const confirmed = runCalls().find((op) => op.confirm);
    expect(confirmed).toMatchObject({ op: 'run', confirm: true, index: -1 });
    expect(confirmed?.changes).toEqual(firstRun?.changes);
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

  it('shows a rejected code error while approval is still pending', async () => {
    vi.mocked(window.electronAPI.db.wadameshWebSettingsConnect).mockResolvedValue({
      ok: false,
      status: 'waiting',
      url: CONSOLE_URL,
    });
    vi.mocked(window.electronAPI.db.wadameshWebSettingsCode).mockResolvedValue({
      ok: false,
      status: 'error',
      error: 'ERR bad code',
    });
    renderWithToast(<WadameshWebSettings consoleUrl={CONSOLE_URL} disabled={false} />);
    expect(await screen.findByText(/Approve Mesh Client on the device screen/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('6-digit device code'), {
      target: { value: '000000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Use code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('ERR bad code');
    expect(screen.getByLabelText('6-digit device code')).toBeInTheDocument();
  });

  it('clears index-based drafts when the device reports a stale page', async () => {
    vi.mocked(window.electronAPI.db.wadameshWebSettingsConnect).mockResolvedValue({
      ok: true,
      status: 'ok',
      url: CONSOLE_URL,
    });
    const request = makeRequestHandler({
      run: () => ({
        ok: false,
        error: 'Page changed on the device.',
        stalePage: true,
      }),
    });
    vi.mocked(window.electronAPI.db.wadameshWebSettingsRequest).mockImplementation(request);
    renderWithToast(<WadameshWebSettings consoleUrl={CONSOLE_URL} disabled={false} />);
    fireEvent.click(await screen.findByRole('switch'));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Page changed on the device.');
  });

  it('keeps the child page and Back control when Back navigation fails', async () => {
    vi.mocked(window.electronAPI.db.wadameshWebSettingsConnect).mockResolvedValue({
      ok: true,
      status: 'ok',
      url: CONSOLE_URL,
    });
    let viewCount = 0;
    const request = vi.fn(
      (
        _url: string,
        _clientId: string,
        op: WadameshWebSettingsRequest,
      ): Promise<WadameshWebSettingsResponse> => {
        if (op.op === 'cats') return Promise.resolve({ ok: true, kind: 'cats', data: CATS });
        if (op.op === 'view') {
          viewCount += 1;
          if (viewCount === 2) return Promise.resolve({ ok: false, error: 'Load failed.' });
          return Promise.resolve({ ok: true, kind: 'view', data: VIEW });
        }
        if (op.op === 'run') {
          return Promise.resolve({
            ok: true,
            kind: 'run',
            data: {
              kind: 'view',
              view: { ti: 'Nested', p: '0', n: 1 },
              items: [{ i: 0, k: 'info', t: 'Child info' }],
            },
          });
        }
        return Promise.resolve({ ok: true, kind: 'close' });
      },
    );
    vi.mocked(window.electronAPI.db.wadameshWebSettingsRequest).mockImplementation(request);
    renderWithToast(<WadameshWebSettings consoleUrl={CONSOLE_URL} disabled={false} />);
    fireEvent.click(await screen.findByRole('switch'));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Child info')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Load failed.');
    expect(screen.getByText('Child info')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
  });

  it('exposes the main-process value length limit on field inputs', async () => {
    vi.mocked(window.electronAPI.db.wadameshWebSettingsConnect).mockResolvedValue({
      ok: true,
      status: 'ok',
      url: CONSOLE_URL,
    });
    const request = makeRequestHandler();
    vi.mocked(window.electronAPI.db.wadameshWebSettingsRequest).mockImplementation(request);
    renderWithToast(<WadameshWebSettings consoleUrl={CONSOLE_URL} disabled={false} />);
    expect(await screen.findByLabelText('Radio name')).toHaveAttribute('maxlength', '24');
  });

  it('shows reconnect after the settings session is lost during a request', async () => {
    vi.mocked(window.electronAPI.db.wadameshWebSettingsConnect).mockResolvedValue({
      ok: true,
      status: 'ok',
      url: CONSOLE_URL,
    });
    const request = makeRequestHandler({
      run: () => ({
        ok: false,
        error: 'The WADAMESH settings session ended. Reconnect to continue.',
        sessionLost: true,
      }),
    });
    vi.mocked(window.electronAPI.db.wadameshWebSettingsRequest).mockImplementation(request);
    renderWithToast(<WadameshWebSettings consoleUrl={CONSOLE_URL} disabled={false} />);
    fireEvent.click(await screen.findByRole('switch'));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('session ended');
    expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument();
  });

  it('closes the active session on unmount and resets state when switching to a radio without a saved URL', async () => {
    localStorage.setItem('mesh-client:wadameshConsole:v1:radio-a', CONSOLE_URL);
    vi.mocked(window.electronAPI.db.wadameshWebSettingsConnect).mockResolvedValue({
      ok: true,
      status: 'ok',
      url: CONSOLE_URL,
    });
    const request = makeRequestHandler();
    vi.mocked(window.electronAPI.db.wadameshWebSettingsRequest).mockImplementation(request);
    const { rerender, unmount } = renderWithToast(
      <WadameshWebSettings radioKey="radio-a" disabled={false} />,
    );
    expect(await screen.findByText('Display brightness')).toBeInTheDocument();

    rerender(<WadameshWebSettings radioKey="radio-b" disabled={false} />);
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(CONSOLE_URL, expect.any(String), { op: 'close' });
    });
    expect(await screen.findByRole('button', { name: 'Connect' })).toBeInTheDocument();
    expect(screen.queryByText('Display brightness')).not.toBeInTheDocument();
    unmount();
  });

  it('keeps a non-default tile selected when clicked a second time', async () => {
    vi.mocked(window.electronAPI.db.wadameshWebSettingsConnect).mockResolvedValue({
      ok: true,
      status: 'ok',
      url: CONSOLE_URL,
    });
    const tileView = {
      view: { ti: 'Theme', p: '-', n: 2 },
      items: [
        { i: 0, k: 'tile' as const, s: 'Light', g: 1, on: 1 },
        { i: 1, k: 'tile' as const, s: 'Dark', g: 1, on: 0 },
      ],
    };
    vi.mocked(window.electronAPI.db.wadameshWebSettingsRequest).mockImplementation(
      (_url, _clientId, op) => {
        if (op.op === 'cats') return Promise.resolve({ ok: true, kind: 'cats', data: CATS });
        if (op.op === 'view') return Promise.resolve({ ok: true, kind: 'view', data: tileView });
        return Promise.resolve({ ok: true, kind: 'close' });
      },
    );
    renderWithToast(<WadameshWebSettings consoleUrl={CONSOLE_URL} disabled={false} />);
    const dark = await screen.findByRole('button', { name: 'Dark' });
    fireEvent.click(dark);
    expect(dark).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(dark);
    expect(dark).toHaveAttribute('aria-pressed', 'true');
  });
});
