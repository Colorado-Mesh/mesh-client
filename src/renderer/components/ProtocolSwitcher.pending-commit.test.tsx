/**
 * Regression: protocol chrome commits with the rail click (sync setProtocol / setActiveTab).
 * Re-selecting the already-selected / pending target is a no-op; a newer click wins.
 * Deferred visit-flag work must not gate chrome (wrapping setActiveTab in startTransition
 * would fail the tab assertion below).
 */
/** @vitest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState, useTransition } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  getPendingProtocolSelection,
  resetProtocolSwitchUiForTests,
  setPendingProtocolSelection,
} from '@/renderer/lib/protocolSwitchUiStore';
import type { MeshProtocol } from '@/renderer/lib/types';

import { ProtocolSwitcher } from './ProtocolSwitcher';

/**
 * Mirrors App scheduleProtocolCommit chrome path: pending + protocol + tab sync,
 * visit-flag style work deferred via useTransition (generation not modeled here).
 */
function SyncChromeCommitHarness() {
  const [protocol, setProtocol] = useState<MeshProtocol>('meshtastic');
  const [activeTab, setActiveTab] = useState(0);
  const [, startTransition] = useTransition();
  const [visitArmed, setVisitArmed] = useState(false);

  useEffect(() => {
    const pending = getPendingProtocolSelection();
    if (pending == null || pending !== protocol) return;
    setPendingProtocolSelection(null);
  }, [protocol]);

  const onProtocolChange = (newProtocol: MeshProtocol) => {
    const pending = getPendingProtocolSelection();
    if (newProtocol === pending) return;
    if (newProtocol === protocol) {
      if (pending == null) return;
      setPendingProtocolSelection(null);
      setProtocol(protocol);
      return;
    }
    const nextTab = newProtocol === 'reticulum' ? 3 : newProtocol === 'meshcore' ? 2 : 1;
    setPendingProtocolSelection(newProtocol);
    setActiveTab(nextTab);
    setProtocol(newProtocol);
    startTransition(() => {
      setVisitArmed(true);
    });
  };

  return (
    <>
      <ProtocolSwitcher
        followPendingSelection
        protocol={protocol}
        unreadByProtocol={{ meshtastic: 0, meshcore: 0, reticulum: 0, meshcom: 0 }}
        onProtocolChange={onProtocolChange}
      />
      <span data-testid="committed-protocol">{protocol}</span>
      <span data-testid="committed-tab">{activeTab}</span>
      <span data-testid="visit-armed">{visitArmed ? 'yes' : 'no'}</span>
    </>
  );
}

describe('ProtocolSwitcher pending commit (sync chrome)', () => {
  beforeEach(() => {
    resetProtocolSwitchUiForTests();
  });

  afterEach(() => {
    resetProtocolSwitchUiForTests();
  });

  it('commits protocol with the rail click; re-select of the same target is a no-op', async () => {
    const user = userEvent.setup();
    render(<SyncChromeCommitHarness />);

    await user.click(screen.getByRole('radio', { name: 'Switch to Reticulum' }));

    expect(screen.getByTestId('committed-protocol')).toHaveTextContent('reticulum');
    expect(screen.getByRole('radio', { name: 'Switch to Reticulum' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    // Pending clears once committed protocol matches.
    expect(getPendingProtocolSelection()).toBeNull();

    await user.click(screen.getByRole('radio', { name: 'Switch to Reticulum' }));
    expect(screen.getByTestId('committed-protocol')).toHaveTextContent('reticulum');
    expect(getPendingProtocolSelection()).toBeNull();
  });

  it('commits the destination tab synchronously before deferred visit-flag work', async () => {
    const user = userEvent.setup();
    render(<SyncChromeCommitHarness />);

    expect(screen.getByTestId('committed-tab')).toHaveTextContent('0');

    await user.click(screen.getByRole('radio', { name: 'Switch to MeshCore' }));

    // Tab must already reflect the destination (sync chrome). If setActiveTab were only
    // inside startTransition, this would still show the previous tab.
    expect(screen.getByTestId('committed-tab')).toHaveTextContent('2');
    expect(screen.getByTestId('committed-protocol')).toHaveTextContent('meshcore');
  });

  it('applies a newer protocol click over an earlier one', async () => {
    const user = userEvent.setup();
    render(<SyncChromeCommitHarness />);

    await user.click(screen.getByRole('radio', { name: 'Switch to Reticulum' }));
    await user.click(screen.getByRole('radio', { name: 'Switch to MeshCore' }));

    expect(screen.getByTestId('committed-protocol')).toHaveTextContent('meshcore');
    expect(screen.getByTestId('committed-tab')).toHaveTextContent('2');
    expect(getPendingProtocolSelection()).toBeNull();
    expect(screen.getByRole('radio', { name: 'Switch to MeshCore' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });
});
