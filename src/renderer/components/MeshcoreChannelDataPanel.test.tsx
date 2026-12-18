import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildMeshcoreChannelDataEntry,
  resetMeshcoreChannelDataStoreForTests,
  useMeshcoreChannelDataStore,
} from '../stores/meshcoreChannelDataStore';
import MeshcoreChannelDataPanel from './MeshcoreChannelDataPanel';

const IDENTITY_ID = 'channel-data-panel-test';

function ingestEntry(overrides?: Partial<Parameters<typeof buildMeshcoreChannelDataEntry>[1]>) {
  useMeshcoreChannelDataStore.getState().ingest(
    IDENTITY_ID,
    buildMeshcoreChannelDataEntry(IDENTITY_ID, {
      source: 'companion',
      receivedAt: Date.UTC(2026, 0, 1, 12, 34, 0),
      channelIdx: 2,
      dataType: 0x0100,
      data: Uint8Array.from([0x41]),
      snr: 5.5,
      rssi: -60,
      hopCount: 3,
      ...overrides,
    }),
  );
}

beforeEach(() => {
  resetMeshcoreChannelDataStoreForTests();
  vi.mocked(window.electronAPI.clipboard.writeText).mockClear();
});

describe('MeshcoreChannelDataPanel', () => {
  it('shows SNR, RSSI, and hop count and supports keyboard row selection and copy', async () => {
    const user = userEvent.setup();
    ingestEntry();
    render(<MeshcoreChannelDataPanel identityId={IDENTITY_ID} />);

    expect(screen.queryByText(/SNR 5\.5/)).not.toBeInTheDocument();
    const selectButton = screen.getByRole('button', {
      name: 'Inspect channel data on #2 (0x0100, MeshCore Open)',
    });
    selectButton.focus();
    await user.keyboard('{Enter}');

    expect(screen.getByText('SNR 5.5 · RSSI -60.0 · 3 hop(s)')).toBeInTheDocument();
    const copyButton = screen.getByRole('button', { name: 'Copy hex' });
    copyButton.focus();
    await user.keyboard('{Enter}');
    expect(window.electronAPI.clipboard.writeText).toHaveBeenCalledWith('41');
  });

  it('preserves row click selection and em dash for missing signal values', () => {
    ingestEntry({ snr: null, rssi: null, hopCount: null });
    render(<MeshcoreChannelDataPanel identityId={IDENTITY_ID} />);

    fireEvent.click(screen.getByText('MeshCore Open'));
    expect(screen.getByText('—')).toBeInTheDocument();
  });
});
