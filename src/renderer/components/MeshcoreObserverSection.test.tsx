import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { MESHCORE_OBSERVER_STORAGE_KEY } from '@/renderer/lib/meshcoreObserverFlags';
import {
  loadMeshcoreObserverSettings,
  MESHCORE_OBSERVER_ANALYZERS,
  saveMeshcoreObserverSettings,
} from '@/renderer/lib/meshcoreObserverSettings';
import {
  type MeshcoreObserverPhase,
  resetMeshcoreObserverStoreForTests,
  useMeshcoreObserverStore,
} from '@/renderer/stores/meshcoreObserverStore';
import type { MeshcoreObserverState } from '@/shared/meshcoreObserver';
import { MAX_MESHCORE_OBSERVER_ANALYZERS } from '@/shared/meshcoreObserver';

import { MeshcoreObserverSection } from './MeshcoreObserverSection';

const engine = vi.hoisted(() => ({ reconcile: vi.fn(() => Promise.resolve()) }));

vi.mock('@/renderer/lib/meshcoreObserverEngine', () => ({
  reconcileMeshcoreObserver: engine.reconcile,
}));

const ON = {
  enabled: true,
  topicPrefix: 'meshcore/DEN',
  analyzers: ['letsmesh-us' as const, 'meshmapper' as const],
};

function mainAnswers(state: Partial<MeshcoreObserverState>): void {
  vi.mocked(window.electronAPI.mqtt.getMeshcoreObserverState).mockResolvedValue({
    active: true,
    packetsShared: 0,
    lastPacketAt: null,
    lastStatusAt: null,
    servers: {},
    ...state,
  });
}

function phase(value: MeshcoreObserverPhase): void {
  act(() => {
    useMeshcoreObserverStore.setState({ phase: value });
  });
}

const theSwitch = () => screen.getByRole('switch', { name: 'Observer' });
const analyzer = (name: string | RegExp) => screen.getByRole('checkbox', { name });

describe('MeshcoreObserverSection', () => {
  beforeEach(() => {
    localStorage.removeItem(MESHCORE_OBSERVER_STORAGE_KEY);
    resetMeshcoreObserverStoreForTests();
    engine.reconcile.mockClear();
    mainAnswers({ active: false });
  });

  it('is off by default and says what it would share before it is turned on', () => {
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
    expect(theSwitch()).toHaveAttribute('aria-checked', 'false');
    expect(theSwitch()).toHaveAccessibleDescription(/name, public key, model/i);
    expect(theSwitch()).toHaveAccessibleDescription(/location is not added/i);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('turns on with nothing chosen, and asks for an area and an analyzer', async () => {
    const user = userEvent.setup();
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
    await user.click(theSwitch());
    phase('setup');
    expect(loadMeshcoreObserverSettings()).toEqual({
      enabled: true,
      topicPrefix: '',
      analyzers: [],
    });
    expect(screen.getAllByRole('checkbox').every((box) => !(box as HTMLInputElement).checked)).toBe(
      true,
    );
    expect(screen.getByRole('status')).toHaveTextContent(/pick an area/i);
  });

  it.each([
    ['meshcore/den', 'meshcore/DEN'],
    ['meshcore/test', ''],
    ['private/topic', ''],
  ])('starts from the chat area %s as %s', async (chatTopicPrefix, expected) => {
    const user = userEvent.setup();
    render(<MeshcoreObserverSection active chatTopicPrefix={chatTopicPrefix} />);
    await user.click(theSwitch());
    expect(loadMeshcoreObserverSettings().topicPrefix).toBe(expected);
  });

  it('keeps choices while it is off', async () => {
    const user = userEvent.setup();
    saveMeshcoreObserverSettings(ON);
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore/SEA" />);
    await user.click(theSwitch());
    expect(loadMeshcoreObserverSettings()).toEqual({ ...ON, enabled: false });
    await user.click(theSwitch());
    expect(loadMeshcoreObserverSettings()).toEqual(ON);
  });

  it('allows every built-in analyzer up to the observer limit', async () => {
    const user = userEvent.setup();
    const allIds = MESHCORE_OBSERVER_ANALYZERS.map(({ id }) => id);
    expect(MAX_MESHCORE_OBSERVER_ANALYZERS).toBeGreaterThanOrEqual(allIds.length);
    saveMeshcoreObserverSettings({
      enabled: true,
      topicPrefix: 'meshcore/DEN',
      analyzers: allIds.slice(0, allIds.length - 1),
    });
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
    const firstUnchecked = screen
      .getAllByRole('checkbox')
      .find((box) => !(box as HTMLInputElement).checked);
    expect(firstUnchecked).toBeDefined();
    await user.click(firstUnchecked!);
    expect(loadMeshcoreObserverSettings().analyzers).toEqual(allIds);
    expect(screen.getByRole('group', { name: 'Analyzers' })).toHaveAccessibleDescription(
      /up to 8/i,
    );
  });

  it('warns when Colorado Mesh is selected with an area its broker rejects', () => {
    saveMeshcoreObserverSettings({
      enabled: true,
      topicPrefix: 'meshcore/WBU',
      analyzers: ['letsmesh-us', 'coloradomesh'],
    });
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore/WBU" />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      /Colorado Mesh only accepts these Area IATA codes:.*DEN.*or meshcore\/test/i,
    );
    act(() => {
      saveMeshcoreObserverSettings({
        enabled: true,
        topicPrefix: 'meshcore/DEN',
        analyzers: ['letsmesh-us', 'coloradomesh'],
      });
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not warn about the Colorado area when Colorado Mesh is not chosen', () => {
    saveMeshcoreObserverSettings({
      enabled: true,
      topicPrefix: 'meshcore/WBU',
      analyzers: ['letsmesh-us'],
    });
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore/WBU" />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each<[MeshcoreObserverPhase, RegExp]>([
    ['radio', /connect a meshcore radio/i],
    ['key', /private key/i],
  ])('explains what it is waiting for in phase %s', (value, text) => {
    saveMeshcoreObserverSettings(ON);
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
    phase(value);
    expect(screen.getByRole('status')).toHaveTextContent(text);
  });

  it('shows how much was shared, when, and each analyzer state', async () => {
    saveMeshcoreObserverSettings(ON);
    mainAnswers({
      packetsShared: 1234,
      lastPacketAt: Date.now() - 2 * 60_000 - 1000,
      servers: { 'mqtt-us-v1.letsmesh.net': 'connected', 'mqtt.meshmapper.net': 'connecting' },
    });
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
    phase('running');
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/sharing/i);
    });
    // Outside the live region, so a screen reader does not read every new count.
    expect(screen.getByText('Packets shared: 1,234. Last one: 2m ago.')).toBeInTheDocument();
    expect(screen.getByRole('status')).not.toHaveTextContent('1,234');
    const list = screen.getByRole('group', { name: 'Analyzers' });
    expect(within(list).getByText('Connected')).toBeInTheDocument();
    expect(within(list).getByText('Connecting')).toBeInTheDocument();
  });

  it.each(['connecting', 'disconnected'] as const)(
    'reads as connecting, not as sharing or off, while the only analyzer is %s',
    async (status) => {
      saveMeshcoreObserverSettings({ ...ON, analyzers: ['letsmesh-us'] });
      mainAnswers({ servers: { 'mqtt-us-v1.letsmesh.net': status } });
      render(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
      phase('running');
      expect(await screen.findByText('Connecting')).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent(/no analyzer is connected/i);
    },
  );

  it('shows why an analyzer failed and tries again on request', async () => {
    const user = userEvent.setup();
    saveMeshcoreObserverSettings(ON);
    mainAnswers({ servers: { 'mqtt-us-v1.letsmesh.net': 'disconnected' } });
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
    act(() => {
      useMeshcoreObserverStore.setState({
        phase: 'running',
        failures: {
          'letsmesh-us': { message: 'Broker said no' },
          meshmapper: { message: 'full', errorKey: 'connectionPanel.meshcoreObserver.limit' },
        },
      });
    });
    expect(screen.getByText('Broker said no')).toBeInTheDocument();
    expect(screen.getByText(/disconnect a feed/i)).toBeInTheDocument();
    expect(screen.getAllByText('Error')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(engine.reconcile).toHaveBeenCalledWith({ retryErrors: true });
  });

  it('follows a change made elsewhere, such as a profile switch', () => {
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
    act(() => {
      saveMeshcoreObserverSettings(ON);
    });
    expect(theSwitch()).toHaveAttribute('aria-checked', 'true');
    expect(analyzer(/^MeshMapper/)).toBeChecked();
  });

  it('asks main for numbers only while it is on screen and running', async () => {
    vi.useFakeTimers();
    try {
      const ask = vi.mocked(window.electronAPI.mqtt.getMeshcoreObserverState);
      ask.mockClear();
      saveMeshcoreObserverSettings(ON);
      const { rerender } = render(
        <MeshcoreObserverSection active={false} chatTopicPrefix="meshcore" />,
      );
      phase('running');
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(ask).not.toHaveBeenCalled();
      rerender(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(ask.mock.calls.length).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('has no axe violations, off and fully set up', async () => {
    const { container } = render(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
    act(() => {
      saveMeshcoreObserverSettings(ON);
      useMeshcoreObserverStore.setState({
        phase: 'running',
        failures: { meshmapper: { message: 'Broker said no' } },
      });
    });
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
