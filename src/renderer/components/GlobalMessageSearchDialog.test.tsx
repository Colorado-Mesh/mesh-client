import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import {
  OFFLINE_MESHCOM_IDENTITY_ID,
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '@/renderer/lib/offlineProtocolIdentities';

import { GlobalMessageSearchDialog } from './GlobalMessageSearchDialog';

describe('GlobalMessageSearchDialog', () => {
  beforeEach(() => {
    vi.mocked(window.electronAPI.db.searchMessages).mockResolvedValue([
      {
        id: 1,
        sender_id: 10,
        sender_name: 'Alpha',
        payload: 'hello mesh search',
        channel: 0,
        timestamp: 1_700_000_000_000,
        packetId: null,
        status: 'acked',
        error: null,
        emoji: null,
        replyId: null,
        to: undefined,
        mqttStatus: null,
        receivedVia: null,
      },
    ]);
    vi.mocked(window.electronAPI.db.searchMeshcoreMessages).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.searchReticulumMessages).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.searchMeshcomMessages).mockResolvedValue([]);
  });

  it('searches and selects a hit', async () => {
    const user = userEvent.setup();
    const onSelectHit = vi.fn();
    const onClose = vi.fn();
    const { container } = render(
      <GlobalMessageSearchDialog
        open
        onClose={onClose}
        enabledProtocols={['meshtastic', 'meshcore', 'reticulum']}
        meshtasticIdentityId={OFFLINE_MESHTASTIC_IDENTITY_ID}
        meshcoreIdentityId={OFFLINE_MESHCORE_IDENTITY_ID}
        reticulumIdentityId="id-1"
        onSelectHit={onSelectHit}
      />,
    );
    hydrateAxeThemeColors(container);

    const input = screen.getByLabelText('Search messages across protocols…');
    await user.type(input, 'hello');

    await waitFor(() => {
      expect(window.electronAPI.db.searchMessages).toHaveBeenCalled();
    });
    expect(await screen.findByText('hello mesh search')).toBeInTheDocument();

    await user.click(screen.getByText('hello mesh search'));
    expect(onSelectHit).toHaveBeenCalledWith(
      expect.objectContaining({
        protocol: 'meshtastic',
        payload: 'hello mesh search',
        channel: 0,
      }),
      'hello',
    );
    expect(onClose).toHaveBeenCalled();
  });

  it('searches MeshCom messages via db.searchMeshcomMessages when MeshCom is selected and passes axe', async () => {
    const user = userEvent.setup();
    const onSelectHit = vi.fn();
    const onClose = vi.fn();
    vi.mocked(window.electronAPI.db.searchMeshcomMessages).mockResolvedValue([
      {
        id: 19,
        from_call: 'OE1XYZ-1',
        to_call_or_group: '42',
        channel_idx: 42,
        text: 'meshcom alpine test',
        timestamp: 1_700_000_000_500,
      },
    ]);

    const { container } = render(
      <GlobalMessageSearchDialog
        open
        onClose={onClose}
        enabledProtocols={['meshtastic', 'meshcore', 'reticulum', 'meshcom']}
        meshtasticIdentityId={OFFLINE_MESHTASTIC_IDENTITY_ID}
        meshcoreIdentityId={OFFLINE_MESHCORE_IDENTITY_ID}
        reticulumIdentityId="id-1"
        meshcomIdentityId={OFFLINE_MESHCOM_IDENTITY_ID}
        onSelectHit={onSelectHit}
      />,
    );

    await user.selectOptions(screen.getByRole('combobox', { name: 'Protocol' }), 'meshcom');
    await user.type(screen.getByLabelText('Search messages across protocols…'), 'alpine');

    expect(await screen.findByText('meshcom alpine test')).toBeInTheDocument();
    expect(window.electronAPI.db.searchMeshcomMessages).toHaveBeenCalledWith(
      OFFLINE_MESHCOM_IDENTITY_ID,
      'alpine',
      expect.any(Number),
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();

    await user.click(screen.getByText('meshcom alpine test'));
    expect(onSelectHit).toHaveBeenCalledWith(
      expect.objectContaining({
        protocol: 'meshcom',
        payload: 'meshcom alpine test',
        channel: 42,
      }),
      'alpine',
    );
    expect(onClose).toHaveBeenCalled();
  });

  it('defers Escape and Tab handling to an earlier-in-DOM dialog with a higher visual z-index', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onUpperEscape = vi.fn();
    const onDocKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) onUpperEscape();
    };
    document.addEventListener('keydown', onDocKeyDown);
    try {
      render(
        <>
          <div style={{ zIndex: 10_001 }}>
            <div role="dialog" aria-modal="true" aria-label="Key verification">
              <button type="button">Verify key</button>
              <button type="button">Close verify</button>
            </div>
          </div>
          <GlobalMessageSearchDialog
            open
            onClose={onClose}
            enabledProtocols={['meshtastic']}
            meshtasticIdentityId={OFFLINE_MESHTASTIC_IDENTITY_ID}
            onSelectHit={vi.fn()}
          />
        </>,
      );

      const upperBtn = screen.getByRole('button', { name: 'Verify key' });
      const upperBtn2 = screen.getByRole('button', { name: 'Close verify' });
      upperBtn.focus();
      expect(upperBtn).toHaveFocus();

      // Tab must not be hijacked into GlobalMessageSearchDialog behind the higher-z-index dialog.
      await user.tab();
      expect(upperBtn2).toHaveFocus();

      await user.keyboard('{Escape}');
      expect(onClose).not.toHaveBeenCalled();
      expect(onUpperEscape).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('keydown', onDocKeyDown);
    }
  });
});
