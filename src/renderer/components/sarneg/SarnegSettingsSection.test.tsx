import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetSarnegStoreForTests, useSarnegStore } from '@/renderer/stores/sarnegStore';

import { SarnegSettingsSection } from './SarnegSettingsSection';

const setSecureSecret = vi.fn<
  (key: string, value: string, requirePersistent?: boolean) => Promise<{ persistent: boolean }>
>(() => Promise.resolve({ persistent: true }));
const removeSecureSecret = vi.fn<(key: string) => Promise<void>>(() => Promise.resolve());
const getCachedSecureSecret = vi.fn<(key: string) => string | null>(() => null);
const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));

vi.mock('@/renderer/components/Toast', () => ({
  useToast: () => ({ addToast }),
}));

vi.mock('@/renderer/lib/secureSecretStorage', () => ({
  setSecureSecret: (...args: [string, string]) => setSecureSecret(...args),
  removeSecureSecret: (...args: [string]) => removeSecureSecret(...args),
  getCachedSecureSecret: (...args: [string]) => getCachedSecureSecret(...args),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));

function renderSection() {
  return render(
    <SarnegSettingsSection
      isLicensed={false}
      composeEnabled={false}
      onComposeEnabledChange={vi.fn()}
      incidentAutoDecode={false}
      onIncidentAutoDecodeChange={vi.fn()}
    />,
  );
}

describe('SarnegSettingsSection heuristic decoding', () => {
  beforeEach(() => {
    setSecureSecret.mockClear();
    setSecureSecret.mockImplementation(() => Promise.resolve({ persistent: true }));
    removeSecureSecret.mockClear();
    getCachedSecureSecret.mockReset();
    getCachedSecureSecret.mockReturnValue(null);
    addToast.mockClear();
    __resetSarnegStoreForTests();
  });

  it('leaves heuristic decoding off by default', () => {
    renderSection();
    expect(
      screen.getByRole('checkbox', { name: 'sarneg.options.decodeUnmarked' }),
    ).not.toBeChecked();
  });

  it('persists the heuristic toggle through the SARNEG options', async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole('checkbox', { name: 'sarneg.options.decodeUnmarked' }));
    await waitFor(() => {
      expect(useSarnegStore.getState().decodeUnmarked).toBe(true);
    });
    expect(setSecureSecret).toHaveBeenCalledWith(
      'sarneg:bundle',
      expect.stringContaining('"decodeUnmarked":true'),
    );
  });

  it('reports a failed save and leaves the toggle retryable', async () => {
    setSecureSecret.mockRejectedValueOnce(new Error('disk full'));
    const user = userEvent.setup();
    renderSection();
    const toggle = screen.getByRole('checkbox', { name: 'sarneg.options.decodeUnmarked' });
    await user.click(toggle);
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith('sarneg.storageFailed', 'error');
    });
    expect(toggle).not.toBeDisabled();
  });

  it('warns when the preference is kept for this session only', async () => {
    setSecureSecret.mockResolvedValueOnce({ persistent: false });
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole('checkbox', { name: 'sarneg.options.decodeUnmarked' }));
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith('sarneg.share.importSessionOnly', 'warning');
    });
    expect(useSarnegStore.getState().decodeUnmarked).toBe(true);
  });
});
