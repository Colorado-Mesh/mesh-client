import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { setMeshcoreIataAirportsForTests } from '@/renderer/lib/meshcoreMqttIataCatalog';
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
    setMeshcoreIataAirportsForTests(null);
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

  it('allows selecting all ten built-in analyzers', async () => {
    const user = userEvent.setup();
    saveMeshcoreObserverSettings(ON);
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
    expect(analyzer(/^Colorado Mesh \(Colorado only\)/)).toBeInTheDocument();
    expect(analyzer(/^EastMesh \(Australia only\)/)).toBeInTheDocument();
    for (const box of screen.getAllByRole('checkbox')) {
      if (!(box as HTMLInputElement).checked) await user.click(box);
    }
    expect(loadMeshcoreObserverSettings().analyzers).toHaveLength(
      MESHCORE_OBSERVER_ANALYZERS.length,
    );
    expect(loadMeshcoreObserverSettings().analyzers).toEqual(
      expect.arrayContaining(MESHCORE_OBSERVER_ANALYZERS.map((a) => a.id)),
    );
    expect(screen.getAllByRole('checkbox').every((box) => (box as HTMLInputElement).checked)).toBe(
      true,
    );
    expect(screen.getByRole('group', { name: 'Analyzers' })).toHaveAccessibleDescription(
      `Pick up to ${MESHCORE_OBSERVER_ANALYZERS.length}; they use the same connection slots as feeds. Works best with a radio that stays in one place.`,
    );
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

  it('shows partial sharing status when only some chosen analyzers are connected', async () => {
    saveMeshcoreObserverSettings(ON);
    mainAnswers({
      packetsShared: 1234,
      lastPacketAt: Date.now() - 2 * 60_000 - 1000,
      servers: { 'mqtt-us-v1.letsmesh.net': 'connected', 'mqtt.meshmapper.net': 'connecting' },
    });
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
    phase('running');
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Sharing with 1 of 2 analyzers.');
    });
    // Outside the live region, so a screen reader does not read every new count.
    expect(screen.getByText('Packets shared: 1,234. Last one: 2m ago.')).toBeInTheDocument();
    expect(screen.getByRole('status')).not.toHaveTextContent('1,234');
    const list = screen.getByRole('group', { name: 'Analyzers' });
    expect(within(list).getByText('Connected')).toBeInTheDocument();
    expect(within(list).getByText('Connecting')).toBeInTheDocument();
  });

  it('shows full sharing status once every chosen analyzer is connected', async () => {
    saveMeshcoreObserverSettings(ON);
    mainAnswers({
      packetsShared: 12,
      lastPacketAt: Date.now() - 5_000,
      servers: { 'mqtt-us-v1.letsmesh.net': 'connected', 'mqtt.meshmapper.net': 'connected' },
    });
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
    phase('running');
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Sharing what this radio hears.');
    });
  });

  it('distinguishes connecting from reconnecting and offers Retry on dropped analyzers', async () => {
    const user = userEvent.setup();
    saveMeshcoreObserverSettings(ON);
    mainAnswers({
      servers: { 'mqtt-us-v1.letsmesh.net': 'connecting', 'mqtt.meshmapper.net': 'disconnected' },
    });
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
    phase('running');
    expect(await screen.findByText('Connecting')).toBeInTheDocument();
    expect(screen.getByText('Reconnecting')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/no analyzer is connected/i);
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(engine.reconcile).toHaveBeenCalledWith({ retryErrors: true, retryBackoff: true });
  });

  it('does not offer Retry when the only reconnecting analyzer is owned by a shared chat or feed session', async () => {
    saveMeshcoreObserverSettings(ON);
    mainAnswers({
      servers: { 'mqtt-us-v1.letsmesh.net': 'connected', 'mqtt.meshmapper.net': 'disconnected' },
      sharedServers: ['mqtt.meshmapper.net'],
    });
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
    phase('running');
    expect(await screen.findByText('Reconnecting')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('warns when Colorado Mesh is checked with an unsupported IATA and switches on click', async () => {
    const user = userEvent.setup();
    setMeshcoreIataAirportsForTests([
      {
        code: 'DEN',
        name: 'Denver International Airport',
        city: 'Denver',
        lat: 39.8607,
        lon: -104.6854,
      },
      { code: 'WBU', name: 'Boulder Municipal', city: 'Boulder', lat: 40.0374, lon: -105.2311 },
    ]);
    saveMeshcoreObserverSettings({
      enabled: true,
      topicPrefix: 'meshcore/WBU',
      analyzers: ['letsmesh-us', 'coloradomesh'],
    });
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore/WBU" />);
    expect(screen.getByText(/WBU is rejected by the broker/i)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Use DEN' }));
    expect(loadMeshcoreObserverSettings().topicPrefix).toBe('meshcore/DEN');
    expect(screen.queryByText(/WBU is rejected by the broker/i)).toBeNull();
  });

  it('hides stale Colorado status and Retry when the area no longer qualifies', async () => {
    const colorado = 'mqtt.meshcore.coloradomesh.org';
    saveMeshcoreObserverSettings({
      ...ON,
      topicPrefix: 'meshcore/WBU',
      analyzers: ['coloradomesh', 'meshmapper'],
    });
    mainAnswers({ servers: { [colorado]: 'disconnected', 'mqtt.meshmapper.net': 'connected' } });
    render(<MeshcoreObserverSection active chatTopicPrefix="meshcore" />);
    phase('running');
    expect(await screen.findByText('Sharing with 1 of 2 analyzers.')).toBeInTheDocument();
    expect(screen.queryByText('Reconnecting')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();

    await userEvent.setup().click(screen.getByRole('checkbox', { name: 'MeshMapper' }));
    expect(screen.getByText(/WBU is rejected by the broker/i)).toBeInTheDocument();
    expect(screen.queryByText(/pick an area|sharing with|sharing what/i)).toBeNull();
  });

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
    expect(engine.reconcile).toHaveBeenCalledWith({ retryErrors: true, retryBackoff: true });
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
