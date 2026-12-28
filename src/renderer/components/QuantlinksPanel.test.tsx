// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { QuantlinksPanel } from '@/renderer/components/QuantlinksPanel';

describe('QuantlinksPanel', () => {
  beforeEach(() => {
    const api = window.electronAPI.quantlinks;
    vi.mocked(api.status).mockResolvedValue({ configured: false });
    vi.mocked(api.chooseNodeStateDir).mockResolvedValue({ selected: true });
    vi.mocked(api.pairingBegin).mockResolvedValue({
      id: '1'.repeat(48),
      label: 'mesh-client',
      sas: '654321',
      expiresAt: 0,
    });
    vi.mocked(api.pairingPoll).mockResolvedValue({ approved: false });
  });

  it('shows the owner comparison string and waits for approval', async () => {
    const user = userEvent.setup();
    render(<QuantlinksPanel />);
    await waitFor(() => {
      expect(window.electronAPI.quantlinks.status).toHaveBeenCalled();
    });
    await user.click(screen.getByRole('button', { name: /select quantlinks node state folder/i }));
    expect(await screen.findByTestId('quantlinks-sas')).toHaveTextContent('654321');
  });

  it('lists objects with an explicit protection boundary', async () => {
    const api = window.electronAPI.quantlinks;
    vi.mocked(api.status).mockResolvedValue({ configured: true });
    vi.mocked(api.listObjects).mockResolvedValue({
      objects: [
        {
          id: [1, 2],
          recipient: { mode: 'personal-endpoint', mailbox: 'alice' },
          sealed_size: 100,
          created_at: 1,
          expires_at: 2,
        },
      ],
    });
    const user = userEvent.setup();
    render(<QuantlinksPanel />);
    const list = await screen.findByRole('button', { name: /list objects/i });
    await user.click(list);
    expect(await screen.findByText(/protected end to end/i)).toBeInTheDocument();
  });
});
