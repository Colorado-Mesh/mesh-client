import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import {
  resetProtocolSwitchUiForTests,
  setPendingProtocolSelection,
} from '@/renderer/lib/protocolSwitchUiStore';
import { REGISTERED_MESH_PROTOCOLS } from '@/renderer/lib/types';

import { ProtocolSwitcher } from './ProtocolSwitcher';

describe('ProtocolSwitcher', () => {
  beforeEach(() => {
    resetProtocolSwitchUiForTests();
  });
  it('renders a pill per registered protocol and switches on click', async () => {
    const user = userEvent.setup();
    const onProtocolChange = vi.fn();

    render(
      <ProtocolSwitcher
        protocol="meshtastic"
        unreadByProtocol={{ meshtastic: 0, meshcore: 3, reticulum: 1, meshcom: 0 }}
        onProtocolChange={onProtocolChange}
      />,
    );

    expect(screen.getByRole('radio', { name: 'Switch to Meshtastic' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('radio', { name: 'Switch to MeshCore, 3 unread' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(screen.getByRole('radio', { name: 'Switch to Reticulum, 1 unread' })).toHaveAttribute(
      'aria-checked',
      'false',
    );

    await user.click(screen.getByRole('radio', { name: 'Switch to MeshCore, 3 unread' }));
    expect(onProtocolChange).toHaveBeenCalledWith('meshcore');
  });

  it('is one single-select radio group; arrow keys move and select', async () => {
    const user = userEvent.setup();
    const onProtocolChange = vi.fn();
    render(
      <ProtocolSwitcher
        protocol="meshcore"
        unreadByProtocol={{ meshtastic: 0, meshcore: 0, reticulum: 0, meshcom: 0 }}
        onProtocolChange={onProtocolChange}
      />,
    );
    const group = screen.getByRole('radiogroup', { name: 'Protocol switcher' });
    expect(group).toHaveAttribute('aria-orientation', 'vertical');
    const active = screen.getByRole('radio', { name: 'Switch to MeshCore' });
    expect(active).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('radio', { name: 'Switch to Meshtastic' })).toHaveAttribute(
      'tabindex',
      '-1',
    );
    active.focus();
    await user.keyboard('{ArrowDown}');
    expect(onProtocolChange).toHaveBeenLastCalledWith('reticulum');
    await user.keyboard('{Home}');
    expect(onProtocolChange).toHaveBeenLastCalledWith('meshtastic');
  });

  it('offers only the enabled protocols; arrow keys wrap within them', async () => {
    const user = userEvent.setup();
    const onProtocolChange = vi.fn();
    render(
      <ProtocolSwitcher
        protocol="meshtastic"
        protocols={['meshtastic', 'reticulum']}
        unreadByProtocol={{ meshtastic: 0, meshcore: 7, reticulum: 0, meshcom: 0 }}
        onProtocolChange={onProtocolChange}
      />,
    );
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('aria-label'))).toEqual([
      'Switch to Meshtastic',
      'Switch to Reticulum',
    ]);
    screen.getByRole('radio', { name: 'Switch to Meshtastic' }).focus();
    await user.keyboard('{ArrowUp}');
    expect(onProtocolChange).toHaveBeenLastCalledWith('reticulum');
    await user.keyboard('{ArrowDown}');
    expect(onProtocolChange).toHaveBeenLastCalledWith('meshtastic');
    await user.keyboard('{End}');
    expect(onProtocolChange).toHaveBeenLastCalledWith('reticulum');
    expect(onProtocolChange).not.toHaveBeenCalledWith('meshcore');
  });

  it('names the active protocol under the rail track and uses full names in a row', () => {
    const { rerender, container } = render(
      <ProtocolSwitcher
        protocol="reticulum"
        unreadByProtocol={{ meshtastic: 0, meshcore: 0, reticulum: 0, meshcom: 0 }}
        onProtocolChange={() => {}}
      />,
    );
    const label = container.querySelector('span[aria-hidden="true"].text-reticulum-500');
    expect(label).toHaveTextContent('Reticulum');
    rerender(
      <ProtocolSwitcher
        orientation="horizontal"
        protocol="reticulum"
        unreadByProtocol={{ meshtastic: 0, meshcore: 0, reticulum: 0, meshcom: 0 }}
        onProtocolChange={() => {}}
      />,
    );
    expect(screen.getAllByRole('radio').map((r) => r.textContent)).toEqual([
      'Meshtastic',
      'MeshCore',
      'Reticulum',
      'MeshCom',
    ]);
  });

  it.each(REGISTERED_MESH_PROTOCOLS)(
    'shows ZapOff on %s while another protocol is active (e.g. Reticulum sidecar problem)',
    (needy) => {
      const active = REGISTERED_MESH_PROTOCOLS.find((p) => p !== needy) ?? 'meshtastic';
      const attention = { meshtastic: false, meshcore: false, reticulum: false, meshcom: false };
      attention[needy] = true;
      const { container } = render(
        <ProtocolSwitcher
          protocol={active}
          unreadByProtocol={{ meshtastic: 0, meshcore: 0, reticulum: 0, meshcom: 0 }}
          attentionByProtocol={attention}
          onProtocolChange={() => {}}
        />,
      );
      const marked = container.querySelectorAll('[data-protocol-attention]');
      expect(marked).toHaveLength(1);
      expect(marked[0]?.closest('[role="radio"]')?.getAttribute('aria-label')).toMatch(
        /Connection needs attention/,
      );
    },
  );

  it('includes unread count in inactive protocol aria-label', () => {
    render(
      <ProtocolSwitcher
        protocol="reticulum"
        unreadByProtocol={{ meshtastic: 12, meshcore: 0, reticulum: 5, meshcom: 0 }}
        onProtocolChange={() => {}}
      />,
    );

    expect(screen.getByRole('radio', { name: 'Switch to Meshtastic, 12 unread' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Switch to MeshCore' })).toBeTruthy();
    // Active protocol never shows unread in the badge/label even if store has a count.
    expect(screen.getByRole('radio', { name: 'Switch to Reticulum' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('shows IconWarning on protocols with a firmware update, including the active one', () => {
    const { container } = render(
      <ProtocolSwitcher
        protocol="meshcom"
        unreadByProtocol={{ meshtastic: 0, meshcore: 0, reticulum: 0, meshcom: 0 }}
        firmwareUpdateByProtocol={{
          meshtastic: false,
          meshcore: true,
          reticulum: false,
          meshcom: true,
        }}
        onProtocolChange={() => {}}
      />,
    );
    expect(container.querySelectorAll('[data-protocol-firmware-update]')).toHaveLength(2);
    expect(
      screen.getByRole('radio', { name: /Switch to MeshCom.*Firmware update available/i }),
    ).toBeTruthy();
    expect(
      screen.getByRole('radio', { name: /Switch to MeshCore.*Firmware update available/i }),
    ).toBeTruthy();
  });

  it('shows ZapOff attention on inactive protocols that need it, not the healthy active one', () => {
    const { container, rerender } = render(
      <ProtocolSwitcher
        protocol="meshtastic"
        unreadByProtocol={{ meshtastic: 0, meshcore: 0, reticulum: 0, meshcom: 0 }}
        attentionByProtocol={{
          meshtastic: true,
          meshcore: true,
          reticulum: false,
          meshcom: false,
        }}
        onProtocolChange={() => {}}
      />,
    );
    // Active protocol never shows the attention icon even when raw attention is true.
    expect(
      screen
        .getByRole('radio', { name: 'Switch to Meshtastic' })
        .querySelector('[data-protocol-attention]'),
    ).toBeNull();
    const meshcore = screen.getByRole('radio', {
      name: 'Switch to MeshCore, Connection needs attention',
    });
    expect(meshcore.querySelector('[data-protocol-attention]')).toBeTruthy();
    expect(container.querySelectorAll('[data-protocol-attention]')).toHaveLength(1);

    rerender(
      <ProtocolSwitcher
        protocol="meshcore"
        unreadByProtocol={{ meshtastic: 0, meshcore: 0, reticulum: 0, meshcom: 0 }}
        attentionByProtocol={{
          meshtastic: true,
          meshcore: true,
          reticulum: false,
          meshcom: false,
        }}
        onProtocolChange={() => {}}
      />,
    );
    expect(
      screen
        .getByRole('radio', { name: 'Switch to MeshCore' })
        .querySelector('[data-protocol-attention]'),
    ).toBeNull();
    expect(
      screen.getByRole('radio', { name: 'Switch to Meshtastic, Connection needs attention' }),
    ).toBeTruthy();
  });

  it('has no serious axe violations with four protocol pills', async () => {
    const { container } = render(
      <ProtocolSwitcher
        protocol="meshcore"
        unreadByProtocol={{ meshtastic: 2, meshcore: 0, reticulum: 4, meshcom: 0 }}
        onProtocolChange={() => {}}
      />,
    );
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('followPendingSelection highlights the store pending protocol without changing the prop', () => {
    render(
      <ProtocolSwitcher
        followPendingSelection
        protocol="meshtastic"
        unreadByProtocol={{ meshtastic: 0, meshcore: 0, reticulum: 0, meshcom: 0 }}
        onProtocolChange={() => {}}
      />,
    );
    expect(screen.getByRole('radio', { name: 'Switch to Meshtastic' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    act(() => {
      setPendingProtocolSelection('reticulum');
    });
    expect(screen.getByRole('radio', { name: 'Switch to Reticulum' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('radio', { name: 'Switch to Meshtastic' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    act(() => {
      setPendingProtocolSelection(null);
    });
    expect(screen.getByRole('radio', { name: 'Switch to Meshtastic' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('wraps cleanly in horizontal orientation (phone More sheet at 150% scale) with zero axe violations', async () => {
    const { container } = render(
      <ProtocolSwitcher
        orientation="horizontal"
        protocol="meshcom"
        unreadByProtocol={{ meshtastic: 1, meshcore: 2, reticulum: 0, meshcom: 0 }}
        onProtocolChange={() => {}}
      />,
    );
    const group = screen.getByRole('radiogroup', { name: 'Protocol switcher' });
    expect(group.className).toContain('flex-wrap');
    expect(group.className).toContain('max-w-full');
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
