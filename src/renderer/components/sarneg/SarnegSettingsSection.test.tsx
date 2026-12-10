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
    removeSecureSecret.mockClear();
    getCachedSecureSecret.mockReset();
    getCachedSecureSecret.mockReturnValue(null);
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
});
