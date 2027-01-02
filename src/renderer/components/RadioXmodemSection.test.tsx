import { Mesh } from '@meshtastic/protobufs';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerMeshtasticSession } from '@/renderer/lib/sessions/meshtasticSession';

import { RadioXmodemSection } from './RadioXmodemSection';
import { ToastProvider } from './Toast';

describe('RadioXmodemSection', () => {
  afterEach(() => {
    registerMeshtasticSession(null);
  });

  describe.each(['Upload file…', 'Download file'])('%s', (button) => {
    it.each([
      { link: 'closed', hasRadio: false, toasts: 0 },
      { link: 'still open', hasRadio: true, toasts: 1 },
    ])(
      'shows $toasts error toasts for a transfer without an answer when the link is $link',
      async ({ hasRadio, toasts }) => {
        registerMeshtasticSession({ hasRadio: () => hasRadio } as never);
        const user = userEvent.setup();
        const transfer = vi.fn().mockRejectedValue({ id: 1, error: Mesh.Routing_Error.TIMEOUT });
        render(
          <ToastProvider>
            <RadioXmodemSection isConnected onXmodemUpload={transfer} onXmodemDownload={transfer} />
          </ToastProvider>,
        );

        await user.click(screen.getByRole('button', { name: button }));

        expect(transfer).toHaveBeenCalledTimes(1);
        await waitFor(() => {
          expect(screen.getByRole('button', { name: button })).toBeEnabled();
        });
        expect(screen.queryAllByText(/^XMODEM failed/)).toHaveLength(toasts);
      },
    );
  });
});
