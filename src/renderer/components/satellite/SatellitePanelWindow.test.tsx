import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
  }),
}));

const hostProps = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock('./hosts/SatelliteMapOverviewHost', () => ({
  SatelliteMapOverviewHost: (props: Record<string, unknown>) => {
    hostProps.push(props);
    return props.windowActions as React.ReactNode;
  },
}));
vi.mock('./hosts/SatelliteMapRadarHost', () => ({
  SatelliteMapRadarHost: (props: Record<string, unknown>) => props.windowActions as React.ReactNode,
}));
vi.mock('./hosts/SatelliteReticulumMapHost', () => ({
  SatelliteReticulumMapHost: (props: Record<string, unknown>) =>
    props.windowActions as React.ReactNode,
}));
vi.mock('./hosts/SatelliteChatHost', () => ({
  SatelliteChatHost: (props: Record<string, unknown>) => props.windowActions as React.ReactNode,
}));
vi.mock('./hosts/SatelliteRoomsHost', () => ({
  SatelliteRoomsHost: (props: Record<string, unknown>) => props.windowActions as React.ReactNode,
}));
vi.mock('./hosts/SatelliteRrcHost', () => ({
  SatelliteRrcHost: (props: Record<string, unknown>) => props.windowActions as React.ReactNode,
}));
vi.mock('./hosts/SatelliteNomadHost', () => ({
  SatelliteNomadHost: (props: Record<string, unknown>) => props.windowActions as React.ReactNode,
}));

import { SatellitePanelWindow } from './SatellitePanelWindow';

const api = window.electronAPI.satellitePanel;

function initDeferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  vi.mocked(api.init).mockReturnValue(promise as ReturnType<typeof api.init>);
  return { resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  hostProps.length = 0;
  document.title = '';
  vi.mocked(api.onSnapshot).mockReturnValue(() => {});
  vi.mocked(api.init).mockResolvedValue({ slot: 'mapOverview:meshtastic', alwaysOnTop: false });
  vi.mocked(api.setAlwaysOnTop).mockResolvedValue(true);
  vi.mocked(api.commandWithAck!).mockResolvedValue({ ok: true });
});

describe('SatellitePanelWindow', () => {
  it('shows an unavailable message when init returns null and reports init rejections', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      vi.mocked(api.init).mockResolvedValueOnce(null);
      const { unmount } = render(<SatellitePanelWindow />);
      expect(await screen.findByText('satellitePanel.unavailable')).toBeTruthy();
      expect(document.title).toBe('');
      unmount();

      vi.mocked(api.init).mockRejectedValueOnce('offline');
      render(<SatellitePanelWindow />);
      expect(await screen.findByText('satellitePanel.unavailable')).toBeTruthy();
      await waitFor(() => {
        expect(errorSpy).toHaveBeenCalledWith(
          'mcL1627 [satellite-panel] window init failed',
          'offline',
        );
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('stays busy before init resolves and ignores late init after unmount', async () => {
    const deferred = initDeferred();
    const { unmount } = render(<SatellitePanelWindow />);
    expect(screen.getByRole('main').getAttribute('aria-busy')).toBe('true');
    unmount();
    deferred.resolve({ slot: 'chat:meshtastic', alwaysOnTop: true });
    await Promise.resolve();
    expect(document.title).toBe('');
  });

  it('queues snapshots until ready, sets the title, forwards commands, and toggles keep-on-top', async () => {
    let emitSnapshot: ((value: unknown) => void) | undefined;
    vi.mocked(api.onSnapshot).mockImplementation((cb) => {
      emitSnapshot = cb;
      return () => {};
    });
    const deferred = initDeferred();
    render(<SatellitePanelWindow />);
    emitSnapshot?.({ first: true });
    emitSnapshot?.({ second: true });
    deferred.resolve({ slot: 'mapOverview:meshtastic', alwaysOnTop: false });

    await waitFor(() => {
      expect(document.title).toBe(
        'satellitePanel.titles.mapOverview:{"protocol":"satellitePanel.protocols.meshtastic"}',
      );
    });
    await waitFor(() => {
      expect(hostProps.length).toBeGreaterThan(0);
    });

    const host = hostProps.at(-1)!;
    expect(host.snapshot).toEqual({ second: true });
    expect(host.command).toBeTypeOf('function');
    expect(host.commandWithAck).toBeTypeOf('function');

    (host.command as (t: string, p?: unknown) => void)('run');
    expect(api.command).toHaveBeenCalledWith({ type: 'run' });
    (host.command as (t: string, p?: unknown) => void)('runWithPayload', { a: 1 });
    expect(api.command).toHaveBeenCalledWith({ type: 'runWithPayload', payload: { a: 1 } });
    await (host.commandWithAck as (t: string) => Promise<{ ok: boolean }>)('ack');
    expect(api.commandWithAck).toHaveBeenCalledWith({ type: 'ack' });

    const pin = await screen.findByRole('button', { name: 'satellitePanel.keepOnTop' });
    fireEvent.click(pin);
    await waitFor(() => {
      expect(api.setAlwaysOnTop).toHaveBeenCalledWith(true);
    });
    await waitFor(() => {
      expect(
        screen
          .getByRole('button', { name: 'satellitePanel.keepOnTop' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
    });
  });

  it('handles missing commandWithAck, failed keep-on-top, and snapshot updates after ready', async () => {
    let emitSnapshot: ((value: unknown) => void) | undefined;
    vi.mocked(api.onSnapshot).mockImplementation((cb) => {
      emitSnapshot = cb;
      return () => {};
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const originalAck = api.commandWithAck;
      Object.defineProperty(api, 'commandWithAck', { configurable: true, value: undefined });
      vi.mocked(api.setAlwaysOnTop).mockRejectedValueOnce(new Error('denied'));
      render(<SatellitePanelWindow />);
      await waitFor(() => {
        expect(hostProps.length).toBeGreaterThan(0);
      });
      const host = hostProps.at(-1)!;
      const result = await (host.commandWithAck as (t: string) => Promise<{ ok: boolean }>)('x');
      expect(result).toEqual({ ok: false, error: 'unavailable' });

      fireEvent.click(screen.getByRole('button', { name: 'satellitePanel.keepOnTop' }));
      await waitFor(() => {
        expect(warn).toHaveBeenCalledWith('mcL1629 [satellite-panel] keep on top failed', 'denied');
      });
      emitSnapshot?.({ live: true });
      await waitFor(() => {
        expect(hostProps.at(-1)?.snapshot).toEqual({ live: true });
      });
      Object.defineProperty(api, 'commandWithAck', { configurable: true, value: originalAck });
    } finally {
      warn.mockRestore();
    }
  });
});
