import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { computeTabMappings } from '@/renderer/lib/appTabMappings';
import { computeNavSections } from '@/renderer/lib/navSections';
import {
  MESHCORE_CAPABILITIES,
  RETICULUM_CAPABILITIES,
} from '@/renderer/lib/radio/BaseRadioProvider';

import type { Translate } from '../../lib/translateTypes';
import { AppRail } from './AppRail';

const identityT = ((key: string) => key) as unknown as Translate;
const meshcoreSections = computeNavSections(
  computeTabMappings(identityT, 'meshcore', MESHCORE_CAPABILITIES),
  MESHCORE_CAPABILITIES,
);
const reticulumSections = computeNavSections(
  computeTabMappings(identityT, 'reticulum', RETICULUM_CAPABILITIES),
  RETICULUM_CAPABILITIES,
);

describe('AppRail', () => {
  it('lists the five sections, then Incident and App', () => {
    render(
      <AppRail
        sections={meshcoreSections}
        activeSectionId="chat"
        badgeCounts={{}}
        onSectionSelect={vi.fn()}
      />,
    );
    const nav = screen.getByRole('navigation', { name: 'Application panels' });
    const names = Array.from(nav.querySelectorAll('button')).map((b) => b.getAttribute('title'));
    expect(names).toEqual(['Chat', 'Network', 'Map', 'Monitor', 'Device', 'Incident', 'App']);
  });

  it('keeps Incident and App outside the scrolling part of the rail (EMCOMM S9)', () => {
    render(
      <AppRail
        header={<div>switcher</div>}
        sections={meshcoreSections}
        activeSectionId="chat"
        badgeCounts={{ Incident: 1 }}
        onSectionSelect={vi.fn()}
      />,
    );
    const nav = screen.getByRole('navigation', { name: 'Application panels' });
    const scroll = nav.querySelector('[data-rail-scroll]');
    const footer = nav.querySelector('[data-rail-footer]');
    expect(scroll?.className).toContain('overflow-y-auto');
    expect(scroll?.className).toContain('[scrollbar-width:thin]');
    expect(footer?.className).toContain('shrink-0');
    expect(footer?.className).toContain('bg-deep-black');
    expect(footer?.className).not.toContain('overflow');
    const footerTitles = Array.from(footer?.querySelectorAll('button') ?? []).map((b) =>
      b.getAttribute('title'),
    );
    expect(footerTitles).toEqual(['Incident', 'App']);
    expect(scroll?.querySelector('[data-nav-section="incident"]')).toBeNull();
  });

  it('opens its tooltips beside the rail so they never cover the next item', () => {
    render(
      <AppRail
        header={<button title="Reticulum">RN</button>}
        sections={meshcoreSections}
        activeSectionId="chat"
        badgeCounts={{}}
        onSectionSelect={vi.fn()}
      />,
    );
    const nav = screen.getByRole('navigation', { name: 'Application panels' });
    expect(nav).toHaveAttribute('data-tooltip-side', 'right');
    // The protocol switcher sits inside the rail, so its tooltips open to the right as well.
    expect(nav).toContainElement(screen.getByRole('button', { name: 'RN' }));
  });

  it('marks the active section with aria-current', () => {
    render(
      <AppRail
        sections={meshcoreSections}
        activeSectionId="device"
        badgeCounts={{}}
        onSectionSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Device' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Chat' })).not.toHaveAttribute('aria-current');
  });

  it('rolls a Connection firmware notice up to the Device rail item, beside ZapOff', () => {
    const { container, rerender } = render(
      <AppRail
        sections={meshcoreSections}
        activeSectionId="chat"
        badgeCounts={{ Connection: 1 }}
        onSectionSelect={vi.fn()}
      />,
    );
    const device = container.querySelector('[data-nav-section="device"]');
    expect(device?.querySelector('[data-device-attention]')).toBeNull();
    expect(device?.textContent).toContain('1');
    expect(device?.querySelector('span.bg-orange-800')).not.toBeNull();
    expect(screen.getByRole('button', { name: /Device, update available/i })).toBeTruthy();

    rerender(
      <AppRail
        sections={meshcoreSections}
        activeSectionId="chat"
        badgeCounts={{ Connection: 1 }}
        deviceAttention
        onSectionSelect={vi.fn()}
      />,
    );
    const both = container.querySelector('[data-nav-section="device"]');
    expect(both?.querySelector('[data-device-attention]')).not.toBeNull();
    expect(both?.querySelector('span.bg-orange-800')).not.toBeNull();
    expect(
      screen.getByRole('button', { name: /update available.*Connection needs attention/i }),
    ).toBeTruthy();
  });

  it('shows no firmware notice on Reticulum when nothing is counted', () => {
    const { container } = render(
      <AppRail
        sections={reticulumSections}
        activeSectionId="chat"
        badgeCounts={{}}
        onSectionSelect={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-nav-section="device"] span.bg-orange-800')).toBeNull();
  });

  it('shows a ZapOff attention marker on Device when deviceAttention is set', () => {
    const { container, rerender } = render(
      <AppRail
        sections={meshcoreSections}
        activeSectionId="chat"
        badgeCounts={{}}
        onSectionSelect={vi.fn()}
      />,
    );
    expect(
      container.querySelector('[data-nav-section="device"] [data-device-attention]'),
    ).toBeNull();
    rerender(
      <AppRail
        sections={meshcoreSections}
        activeSectionId="chat"
        badgeCounts={{}}
        deviceAttention
        onSectionSelect={vi.fn()}
      />,
    );
    const device = container.querySelector('[data-nav-section="device"]');
    expect(device?.querySelector('[data-device-attention]')).not.toBeNull();
    expect(screen.getByRole('button', { name: /Connection needs attention/i })).toBeTruthy();
  });

  it('shows an IconWarning on Device when deviceFirmwareUpdate is set', () => {
    const { container } = render(
      <AppRail
        sections={meshcoreSections}
        activeSectionId="chat"
        badgeCounts={{}}
        deviceFirmwareUpdate
        onSectionSelect={vi.fn()}
      />,
    );
    const device = container.querySelector('[data-nav-section="device"]');
    expect(device?.querySelector('[data-device-firmware-update]')).not.toBeNull();
    expect(screen.getByRole('button', { name: /Firmware update available/i })).toBeTruthy();
  });

  it('calls onSectionSelect with the section id', async () => {
    const user = userEvent.setup();
    const onSectionSelect = vi.fn();
    render(
      <AppRail
        sections={meshcoreSections}
        activeSectionId="chat"
        badgeCounts={{}}
        onSectionSelect={onSectionSelect}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Monitor' }));
    expect(onSectionSelect).toHaveBeenCalledWith('monitor');
  });

  it('sums Chat and Rooms unread into the Chat section badge', () => {
    render(
      <AppRail
        sections={meshcoreSections}
        activeSectionId="device"
        badgeCounts={{ Chat: 4, Rooms: 2 }}
        onSectionSelect={vi.fn()}
      />,
    );
    const chat = screen.getByRole('button', { name: 'Chat, 6 unread' });
    expect(chat).toHaveTextContent('6');
    expect(chat.querySelector('.bg-red-600')).not.toBeNull();
  });

  it('shows the Incident badge with the open-incident label', () => {
    render(
      <AppRail
        sections={meshcoreSections}
        activeSectionId="chat"
        badgeCounts={{ Incident: 2 }}
        onSectionSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Incident, 2 open incidents' })).toBeInTheDocument();
  });

  it('shows Reticulum pending file offers on Network in amber', () => {
    render(
      <AppRail
        sections={reticulumSections}
        activeSectionId="chat"
        badgeCounts={{ Remote: 3 }}
        onSectionSelect={vi.fn()}
      />,
    );
    const network = screen.getByRole('button', {
      name: /^Network, 3 pending inbound file offers$/,
    });
    expect(network.querySelector('.bg-orange-800')).not.toBeNull();
  });

  it('caps section badges at 99+', () => {
    render(
      <AppRail
        sections={meshcoreSections}
        activeSectionId="device"
        badgeCounts={{ Chat: 150 }}
        onSectionSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Chat, 99+ unread' })).toHaveTextContent('99+');
  });

  it('renders the header slot above the sections', () => {
    render(
      <AppRail
        header={<div data-testid="rail-header" />}
        sections={meshcoreSections}
        activeSectionId="chat"
        badgeCounts={{}}
        onSectionSelect={vi.fn()}
      />,
    );
    const nav = screen.getByRole('navigation', { name: 'Application panels' });
    const scroll = nav.querySelector('[data-rail-scroll]');
    expect(scroll?.firstElementChild).toBe(screen.getByTestId('rail-header'));
  });

  it('has no axe violations with badges', async () => {
    const { container } = render(
      <AppRail
        sections={reticulumSections}
        activeSectionId="chat"
        badgeCounts={{ Chat: 12, Remote: 1, Incident: 1 }}
        onSectionSelect={vi.fn()}
      />,
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('gives Reticulum an RRC entry and a Nomad Network entry between Map and Monitor', () => {
    render(
      <AppRail
        sections={reticulumSections}
        activeSectionId="chat"
        badgeCounts={{}}
        onSectionSelect={vi.fn()}
      />,
    );
    const nav = screen.getByRole('navigation', { name: 'Application panels' });
    const names = Array.from(nav.querySelectorAll('button')).map((b) => b.getAttribute('title'));
    expect(names.slice(0, 7)).toEqual([
      'Chat',
      'Network',
      'Map',
      'RRC',
      'Nomad Network',
      'Git',
      'Monitor',
    ]);
    // The 72px rail shows "Nomad" instead of a truncated "Nomad…"; the name stays in full.
    const nomad = screen.getByRole('button', { name: 'Nomad Network' });
    expect(nomad).toHaveTextContent(/^Nomad$/);
  });

  describe('pinned panels', () => {
    const pins = [
      { tabIndex: 1, iconSlot: 'Chat' as const, label: 'Chat', shortcut: 'Ctrl+1' },
      { tabIndex: 3, iconSlot: 'Map' as const, label: 'Map', shortcut: 'Ctrl+3' },
    ];

    it('shows launcher pins after the sections with their shortcut in the tooltip', () => {
      render(
        <AppRail
          sections={meshcoreSections}
          activeSectionId="chat"
          badgeCounts={{}}
          onSectionSelect={vi.fn()}
          pins={pins}
          activeTabIndex={3}
        />,
      );
      const nav = screen.getByRole('navigation', { name: 'Application panels' });
      const scroll = nav.querySelector('[data-rail-scroll]');
      const pinButtons = Array.from(scroll?.querySelectorAll('[data-rail-pin]') ?? []);
      expect(pinButtons.map((b) => b.getAttribute('title'))).toEqual([
        'Chat (Ctrl+1)',
        'Map (Ctrl+3)',
      ]);
      expect(pinButtons[1]).toHaveClass('text-bright-green');
      expect(pinButtons[0]).not.toHaveClass('text-bright-green');
    });

    it('marks the active pin with aria-current', () => {
      render(
        <AppRail
          sections={meshcoreSections}
          activeSectionId="chat"
          badgeCounts={{}}
          onSectionSelect={vi.fn()}
          pins={pins}
          activeTabIndex={3}
        />,
      );
      expect(screen.getByRole('button', { name: 'Map (Ctrl+3)' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      expect(screen.getByRole('button', { name: 'Chat (Ctrl+1)' })).not.toHaveAttribute(
        'aria-current',
      );
    });

    it('opens the pinned panel on click', async () => {
      const user = userEvent.setup();
      const onPinSelect = vi.fn();
      render(
        <AppRail
          sections={meshcoreSections}
          activeSectionId="chat"
          badgeCounts={{}}
          onSectionSelect={vi.fn()}
          pins={pins}
          onPinSelect={onPinSelect}
        />,
      );
      // The shortcut in the name keeps the pin distinct from the Map section button.
      await user.click(screen.getByRole('button', { name: 'Map (Ctrl+3)' }));
      expect(onPinSelect).toHaveBeenCalledWith(3);
    });

    it('renders nothing extra when no pin is visible', () => {
      render(
        <AppRail
          sections={meshcoreSections}
          activeSectionId="chat"
          badgeCounts={{}}
          onSectionSelect={vi.fn()}
        />,
      );
      expect(document.querySelector('[data-rail-pin]')).toBeNull();
    });

    it('has no axe violations with pins', async () => {
      const { container } = render(
        <AppRail
          sections={meshcoreSections}
          activeSectionId="chat"
          badgeCounts={{}}
          onSectionSelect={vi.fn()}
          pins={pins}
          activeTabIndex={1}
        />,
      );
      hydrateAxeThemeColors(container);
      expect(await axe(container)).toHaveNoViolations();
    });
  });
});
