import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { reloadWindow } from '@/renderer/lib/reloadWindow';

import { RetryableLazy } from './RetryableLazy';

vi.mock('@/renderer/lib/reloadWindow', () => ({ reloadWindow: vi.fn() }));

describe('RetryableLazy', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(reloadWindow).mockReset();
  });
  it('renders the lazy component after load', async () => {
    function Ready() {
      return <div>ready-overlay</div>;
    }
    render(
      <RetryableLazy
        loader={() => Promise.resolve({ default: Ready })}
        fallback={<div>loading</div>}
      >
        {(C) => <C />}
      </RetryableLazy>,
    );
    expect(screen.getByText('loading')).toBeInTheDocument();
    expect(await screen.findByText('ready-overlay')).toBeInTheDocument();
  });

  it('retries with a fresh lazy() after a rejected import', async () => {
    const user = userEvent.setup();
    let calls = 0;
    function Ready() {
      return <div>recovered</div>;
    }
    render(
      <RetryableLazy
        loader={() => {
          calls += 1;
          if (calls === 1) return Promise.reject(new Error('chunk failed'));
          return Promise.resolve({ default: Ready });
        }}
        fallback={<div>loading</div>}
      >
        {(C) => <C />}
      </RetryableLazy>,
    );
    expect(await screen.findByRole('button', { name: 'Try Again' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    await waitFor(() => {
      expect(screen.getByText('recovered')).toBeInTheDocument();
    });
    expect(calls).toBe(2);
  });

  it.each(['dialog', 'strip'] as const)(
    'reloads the window instead of retrying a stale %s chunk URL',
    async (errorVariant) => {
      const user = userEvent.setup();
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      let calls = 0;
      render(
        <RetryableLazy
          loader={() => {
            calls += 1;
            return Promise.reject(
              new Error(
                'Failed to fetch dynamically imported module: mesh-client://renderer/assets/AppAboutSection-Cqr-mDZk.js',
              ),
            );
          }}
          fallback={<div>loading</div>}
          errorVariant={errorVariant}
        >
          {(C) => <C />}
        </RetryableLazy>,
      );
      expect(await screen.findByText(/Some app files changed/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Try Again' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Reload app' }));
      expect(reloadWindow).toHaveBeenCalledTimes(1);
      expect(calls).toBe(1);
      expect(consoleError).toHaveBeenCalled();
    },
  );
});
