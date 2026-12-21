import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import type * as Recharts from 'recharts';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';

import PacketDistributionPanel from './PacketDistributionPanel';

vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof Recharts>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) => (
      <actual.ResponsiveContainer width={200} height={200}>
        {children}
      </actual.ResponsiveContainer>
    ),
  };
});

describe('PacketDistributionPanel', () => {
  it('labels the Meshtastic source filter and packet type filter selects and passes axe', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <PacketDistributionPanel
        variant="meshtastic"
        packets={[
          {
            ts: Date.now(),
            snr: 5,
            rssi: -80,
            raw: new Uint8Array([1, 2, 3, 4]),
            fromNodeId: 0x11223344,
            portLabel: 'TEXT_MESSAGE_APP',
            viaMqtt: false,
          },
        ]}
        getNodeLabel={(id) => `Node ${id}`}
      />,
    );

    const sourceSelect = screen.getByRole('combobox', { name: 'Filter packets by source' });
    expect(sourceSelect).toHaveAttribute('data-setting-anchor', 'stats.packets.sourceFilter');

    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();

    await user.click(screen.getByRole('button', { name: 'Distribution by Type' }));
    const typeSelect = screen.getByRole('combobox', { name: 'Filter packets by type' });
    expect(typeSelect).toBeInTheDocument();

    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('ignores the hidden Overall time filter in the by-type view and matches type counts', async () => {
    const user = userEvent.setup();
    const now = Date.now();
    render(
      <PacketDistributionPanel
        variant="meshtastic"
        packets={[
          {
            ts: now - 2 * 60 * 60 * 1000,
            snr: 5,
            rssi: -80,
            raw: new Uint8Array([1]),
            fromNodeId: 1,
            portLabel: 'OLD_APP',
            viaMqtt: false,
          },
          {
            ts: now,
            snr: 5,
            rssi: -80,
            raw: new Uint8Array([2]),
            fromNodeId: 2,
            portLabel: 'NEW_APP',
            viaMqtt: false,
          },
        ]}
        getNodeLabel={(id) => `Node ${id}`}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Last Hour' }));
    expect(screen.getByText('1 packet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Distribution by Type' }));
    expect(screen.getByText('2 packets')).toBeInTheDocument();
    const typeSelect = screen.getByRole('combobox', { name: 'Filter packets by type' });
    expect(typeSelect).toHaveTextContent('OLD_APP (1)');
    expect(typeSelect).toHaveTextContent('NEW_APP (1)');
  });

  it('uses accessible text-muted contrast for empty states with zero axe violations', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <PacketDistributionPanel
        variant="meshtastic"
        packets={[]}
        getNodeLabel={(id) => `Node ${id}`}
      />,
    );

    expect(container.querySelector('.text-ink-600')).toBeNull();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();

    await user.click(screen.getByRole('button', { name: 'Distribution by Type' }));
    expect(screen.getByText('No packets captured yet.')).toHaveClass('text-muted');
    expect(container.querySelector('.text-ink-600')).toBeNull();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
