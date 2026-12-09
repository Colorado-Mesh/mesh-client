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
});
