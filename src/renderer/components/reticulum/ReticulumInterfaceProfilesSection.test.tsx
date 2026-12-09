import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type InterfaceProfilesState,
  saveInterfaceProfiles,
} from '@/renderer/lib/reticulum/interfaceProfiles';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

import { ReticulumInterfaceProfilesSection } from './ReticulumInterfaceProfilesSection';

describe('ReticulumInterfaceProfilesSection (RET-31)', () => {
  const interfaces = [
    { id: 'iface-tcp', name: 'TCP Hub', type: 'tcp', enabled: false, status: 'down' },
    { id: 'iface-rf', name: 'RNode RF', type: 'rnode', enabled: true, status: 'up' },
  ];

  beforeEach(() => {
    localStorage.clear();
  });

  it('enables the Default profile button when a named profile is active and restores defaultMembers on click', async () => {
    const user = userEvent.setup();
    const state: InterfaceProfilesState = {
      version: 1,
      defaultMembers: ['TCP Hub'],
      profiles: [{ id: 'p-rf', name: 'RF Only', members: ['RNode RF'] }],
    };
    saveInterfaceProfiles(state);

    const onToggle = vi.fn().mockResolvedValue(undefined);
    render(
      <ReticulumInterfaceProfilesSection
        interfaces={interfaces}
        actionsDisabled={false}
        onToggle={onToggle}
      />,
    );

    const defaultBtn = screen.getByRole('button', {
      name: /connectionPanel\.reticulumInterfaces\.profilesDefault/,
    });
    expect(defaultBtn).not.toBeDisabled();

    await user.click(defaultBtn);
    await waitFor(() => {
      expect(onToggle).toHaveBeenCalledWith('iface-tcp', true, 'tcp');
      expect(onToggle).toHaveBeenCalledWith('iface-rf', false, 'rnode');
    });
  });

  it('disables the Default profile button when Default is already active', () => {
    const state: InterfaceProfilesState = {
      version: 1,
      defaultMembers: ['RNode RF'],
      profiles: [{ id: 'p-tcp', name: 'TCP Only', members: ['TCP Hub'] }],
    };
    saveInterfaceProfiles(state);

    render(
      <ReticulumInterfaceProfilesSection
        interfaces={interfaces}
        actionsDisabled={false}
        onToggle={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    const defaultBtn = screen.getByRole('button', {
      name: /connectionPanel\.reticulumInterfaces\.profilesDefault/,
    });
    expect(defaultBtn).toBeDisabled();
  });

  it('preserves saved Default target and keeps Default retryable when restoration fails partway through', async () => {
    const user = userEvent.setup();
    const initialInterfaces = [
      { id: 'iface-tcp', name: 'TCP Hub', type: 'tcp', enabled: false, status: 'down' },
      { id: 'iface-udp', name: 'UDP LAN', type: 'udp', enabled: false, status: 'down' },
      { id: 'iface-rf', name: 'RNode RF', type: 'rnode', enabled: true, status: 'up' },
    ];
    saveInterfaceProfiles({
      version: 1,
      defaultMembers: ['TCP Hub', 'UDP LAN'],
      profiles: [{ id: 'p-rf', name: 'RF Only', members: ['RNode RF'] }],
    });

    // Simulate enabling TCP succeeding while enabling UDP fails partway through.
    const onToggle = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    const { rerender } = render(
      <ReticulumInterfaceProfilesSection
        interfaces={initialInterfaces}
        actionsDisabled={false}
        onToggle={onToggle}
      />,
    );

    const defaultBtn = screen.getByRole('button', {
      name: /connectionPanel\.reticulumInterfaces\.profilesDefault/,
    });
    await user.click(defaultBtn);

    // Rerender with partially applied live state [RNode RF, TCP Hub].
    rerender(
      <ReticulumInterfaceProfilesSection
        interfaces={[
          { id: 'iface-tcp', name: 'TCP Hub', type: 'tcp', enabled: true, status: 'up' },
          { id: 'iface-udp', name: 'UDP LAN', type: 'udp', enabled: false, status: 'down' },
          { id: 'iface-rf', name: 'RNode RF', type: 'rnode', enabled: true, status: 'up' },
        ]}
        actionsDisabled={false}
        onToggle={onToggle}
      />,
    );

    // Default must remain enabled and preserve the original [TCP Hub, UDP LAN] target for retry.
    const retryBtn = screen.getByRole('button', {
      name: /connectionPanel\.reticulumInterfaces\.profilesDefault/,
    });
    expect(retryBtn).not.toBeDisabled();
  });
});
