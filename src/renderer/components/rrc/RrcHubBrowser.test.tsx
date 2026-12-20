import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import type { RrcHubInfo } from '@/shared/rrc-types';

import { RrcHubBrowser } from './RrcHubBrowser';

const hubA: RrcHubInfo = {
  destination_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  display_name: 'Hub A',
  recommended: false,
  favorited: true,
  source: 'discovered',
};

const hubB: RrcHubInfo = {
  destination_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  display_name: 'Hub B',
  recommended: false,
  favorited: true,
  source: 'manual',
};

const hubC: RrcHubInfo = {
  destination_hash: 'cccccccccccccccccccccccccccccccc',
  display_name: 'Hub C',
  recommended: false,
  favorited: false,
  source: 'discovered',
  hops: 1,
};

function renderBrowser(
  overrides: Partial<ComponentProps<typeof RrcHubBrowser>> = {},
): ReturnType<typeof render> {
  return render(
    <RrcHubBrowser
      sidecarRunning
      hubSearch=""
      onHubSearchChange={() => {}}
      nickname="tester"
      onNicknameChange={() => {}}
      connected={[]}
      favourites={[hubA, hubB]}
      discovered={[hubC]}
      hubDestHash={hubA.destination_hash}
      unreadForHub={() => 0}
      statusForHub={() => null}
      isHubAutoJoin={() => false}
      manualHash=""
      onManualHashChange={() => {}}
      hubTab="favourites"
      onHubTabChange={() => {}}
      onConnect={() => {}}
      onToggleFavorite={() => {}}
      onToggleAutoJoin={() => {}}
      onManualConnect={() => {}}
      {...overrides}
    />,
  );
}

describe('RrcHubBrowser', () => {
  it('shows connected hubs only on the Connected tab', () => {
    renderBrowser({
      hubTab: 'connected',
      connected: [hubA],
      favourites: [hubB],
      discovered: [hubC],
    });
    expect(screen.getByRole('button', { name: /Select hub Hub A/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Select hub Hub B/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Select hub Hub C/i })).not.toBeInTheDocument();
  });

  it('shows favourites on the Favourites tab and not discovered hubs', () => {
    renderBrowser();
    expect(screen.getByRole('button', { name: /Select hub Hub A/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Select hub Hub B/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Select hub Hub C/i })).not.toBeInTheDocument();
  });

  it('shows discovered hubs only on the Discovered tab', () => {
    renderBrowser({ hubTab: 'discovered' });
    expect(screen.getByRole('button', { name: /Select hub Hub C/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Select hub Hub A/i })).not.toBeInTheDocument();
  });

  it('requests Connected tab via onHubTabChange', async () => {
    const user = userEvent.setup();
    const onHubTabChange = vi.fn();
    renderBrowser({ onHubTabChange });
    await user.click(screen.getByRole('radio', { name: 'Connected' }));
    expect(onHubTabChange).toHaveBeenCalledWith('connected');
  });

  it('requests Discovered tab via onHubTabChange', async () => {
    const user = userEvent.setup();
    const onHubTabChange = vi.fn();
    renderBrowser({ onHubTabChange });
    await user.click(screen.getByRole('radio', { name: 'Discovered' }));
    expect(onHubTabChange).toHaveBeenCalledWith('discovered');
  });

  it('shows empty Connected copy when there are no linked hubs', () => {
    renderBrowser({ hubTab: 'connected', connected: [] });
    expect(screen.getByText(/No RRC hubs connected/i)).toBeInTheDocument();
  });

  it('shows empty Favourites copy when there are no starred hubs', () => {
    renderBrowser({ favourites: [] });
    expect(screen.getByText(/No favourite RRC hubs yet/i)).toBeInTheDocument();
  });

  it('keeps hub rows clickable while a prior connect is in flight', async () => {
    const user = userEvent.setup();
    const onConnect = vi.fn();
    renderBrowser({
      statusForHub: (hash) => (hash === hubA.destination_hash ? 'connecting' : null),
      onConnect,
    });

    const hubBBtn = screen.getByRole('button', { name: /Select hub Hub B/i });
    expect(hubBBtn).not.toBeDisabled();
    await user.click(hubBBtn);
    expect(onConnect).toHaveBeenCalledWith(hubB.destination_hash);
  });

  it('shows unread badge on hubs with waiting messages', () => {
    renderBrowser({
      unreadForHub: (hash) => (hash === hubA.destination_hash ? 4 : 0),
    });

    expect(screen.getByText('4')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Select hub Hub A, .+, 4 unread/i }),
    ).toBeInTheDocument();
  });

  it('shows connected and auto-join markers', () => {
    renderBrowser({
      statusForHub: (hash) => (hash === hubA.destination_hash ? 'active' : null),
      isHubAutoJoin: (hash) => hash === hubB.destination_hash,
    });

    // Status dots, not glyphs: connected is the green dot, auto-join (not linked) a hollow ring.
    expect(screen.getByTitle('Connected').firstElementChild).toHaveClass('bg-status-success');
    expect(screen.getByTitle('Auto-join enabled').firstElementChild).toHaveClass('border-ink-400');
  });

  it('toggles hub auto-join with the Auto chip', async () => {
    const user = userEvent.setup();
    const onToggleAutoJoin = vi.fn();
    renderBrowser({ onToggleAutoJoin });

    await user.click(screen.getAllByRole('button', { name: 'Turn on hub auto-join' })[0]);
    expect(onToggleAutoJoin).toHaveBeenCalledWith(hubA.destination_hash);
  });

  it('shows pressed state when hub auto-join is enabled', () => {
    renderBrowser({
      isHubAutoJoin: (hash) => hash === hubA.destination_hash,
    });
    const onBtn = screen.getByRole('button', { name: 'Turn off hub auto-join' });
    expect(onBtn).toHaveAttribute('aria-pressed', 'true');
    expect(onBtn).toHaveAttribute('title', expect.stringMatching(/click to turn off/i));
  });

  it('warns when the selected hub announced without a stamp', async () => {
    const outdated: RrcHubInfo = {
      ...hubC,
      announce_stamped: false,
    };
    const { container } = renderBrowser({
      hubTab: 'discovered',
      discovered: [outdated],
      hubDestHash: outdated.destination_hash,
    });
    expect(screen.getByText('Out of date')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Select hub Hub C.*Out of date/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/out of date/i);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('keeps the outdated warning when search hides the selected hub', () => {
    const outdated: RrcHubInfo = {
      ...hubC,
      announce_stamped: false,
    };
    renderBrowser({
      hubTab: 'discovered',
      discovered: [],
      hubSearch: 'no-match',
      hubDestHash: outdated.destination_hash,
      selectedHub: outdated,
    });
    expect(screen.queryByRole('button', { name: /Select hub Hub C/i })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/out of date/i);
  });

  it('does not warn for a stamped or unknown hub', () => {
    renderBrowser({
      hubTab: 'discovered',
      discovered: [{ ...hubC, announce_stamped: true }],
      hubDestHash: hubC.destination_hash,
    });
    expect(screen.queryByText('Out of date')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Select hub Hub C/i })).not.toHaveAccessibleName(
      /Out of date/i,
    );
  });

  it('clicking a connected hub still invokes onConnect (panel focuses without IPC)', async () => {
    const user = userEvent.setup();
    const onConnect = vi.fn();
    renderBrowser({
      statusForHub: (hash) => (hash === hubB.destination_hash ? 'active' : null),
      onConnect,
    });

    await user.click(screen.getByRole('button', { name: /Select hub Hub B/i }));
    expect(onConnect).toHaveBeenCalledWith(hubB.destination_hash);
  });
});
