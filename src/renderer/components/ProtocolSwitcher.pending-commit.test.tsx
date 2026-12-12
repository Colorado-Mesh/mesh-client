/**
 * Regression: protocol chrome commits with the rail click (sync setProtocol).
 * Re-selecting the already-selected / pending target is a no-op; a newer click wins.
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
 * Mirrors App scheduleProtocolCommit chrome path: pending + setProtocol sync,
 * visit-flag style work deferred via useTransition (generation not modeled here).
 */
function SyncChromeCommitHarness() {
  const [protocol, setProtocol] = useState<MeshProtocol>('meshtastic');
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
    setPendingProtocolSelection(newProtocol);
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

  it('applies a newer protocol click over an earlier one', async () => {
    const user = userEvent.setup();
    render(<SyncChromeCommitHarness />);

    await user.click(screen.getByRole('radio', { name: 'Switch to Reticulum' }));
    await user.click(screen.getByRole('radio', { name: 'Switch to MeshCore' }));

    expect(screen.getByTestId('committed-protocol')).toHaveTextContent('meshcore');
    expect(getPendingProtocolSelection()).toBeNull();
    expect(screen.getByRole('radio', { name: 'Switch to MeshCore' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });
});
