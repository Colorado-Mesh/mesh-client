import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';

import { TopTalkersCard } from './TopTalkersCard';

const now = Date.now();
const packets = [
  {
    ts: now - 1000,
    snr: 1,
    rssi: -100,
    raw: new Uint8Array(20),
    fromNodeId: 1,
    portLabel: 'TEXT',
    viaMqtt: false,
    packetId: 1,
  },
  {
    ts: now - 2000,
    snr: 1,
    rssi: -100,
    raw: new Uint8Array(20),
    fromNodeId: 2,
    portLabel: 'TEXT',
    viaMqtt: false,
    packetId: 2,
  },
];

describe('TopTalkersCard', () => {
  beforeEach(() => {
    localStorage.removeItem('mesh-client:topTalkers:open');
  });

  it('expands to a ranking and flags nothing for ordinary traffic', async () => {
    render(
      <TopTalkersCard
        variant="meshtastic"
        packets={packets}
        getNodeLabel={(key) => `node-${key}`}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /top talkers/i }));
    expect(screen.getByText('node-1')).toBeInTheDocument();
    expect(screen.queryByText('flooding?')).not.toBeInTheDocument();
  });

  it('hides the ineffective RF-only filter for Reticulum', async () => {
    render(<TopTalkersCard variant="reticulum" packets={[]} getNodeLabel={(key) => key} />);
    await userEvent.click(screen.getByRole('button', { name: /top talkers/i }));
    expect(screen.queryByRole('checkbox', { name: /RF only/i })).not.toBeInTheDocument();
  });

  it('has no axe violations', async () => {
    const { container } = render(
      <TopTalkersCard variant="meshtastic" packets={packets} getNodeLabel={(key) => key} />,
    );
    await userEvent.click(screen.getByRole('button', { name: /top talkers/i }));
    expect(screen.getByRole('table')).toBeInTheDocument();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
