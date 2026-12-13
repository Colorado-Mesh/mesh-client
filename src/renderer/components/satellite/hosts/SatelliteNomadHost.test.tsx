import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { buildNomadSnapshot } from '@/renderer/lib/satellite/satelliteSnapshots';

import { SatelliteNomadHost } from './SatelliteNomadHost';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      typeof opts?.name === 'string' ? `${key}:${opts.name}` : key,
  }),
}));

describe('SatelliteNomadHost page directory', () => {
  it('opens a favourite or announce from the pop-out', async () => {
    const user = userEvent.setup();
    const command = vi.fn();
    const snapshot = buildNomadSnapshot({
      identityId: 'ret-1',
      hash: null,
      path: '/',
      content: null,
      fitWidth: true,
      nodes: [
        { destination_hash: 'favhash', display_name: 'Starred', favorited: true },
        { destination_hash: 'annhash', display_name: 'Announce only', favorited: false },
      ],
    });

    render(
      <SatelliteNomadHost
        snapshot={snapshot}
        command={command}
        commandWithAck={() => Promise.resolve({ ok: true })}
        windowActions={null}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'nomadNetwork.openNode:Starred' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'nomadNetwork.openNode:Announce only' }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'nomadNetwork.announces' }));
    await user.click(screen.getByRole('button', { name: 'nomadNetwork.openNode:Announce only' }));

    expect(command).toHaveBeenCalledWith('nomadOpenNode', {
      hash: 'annhash',
      identityId: 'ret-1',
    });
  });
});
