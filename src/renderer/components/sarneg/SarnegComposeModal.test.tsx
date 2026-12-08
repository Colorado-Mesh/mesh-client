import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetSarnegStoreForTests, useSarnegStore } from '@/renderer/stores/sarnegStore';

import { SarnegComposeModal } from './SarnegComposeModal';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));

describe('SarnegComposeModal', () => {
  beforeEach(() => {
    __resetSarnegStoreForTests({ primary: 'BLACKHORSE' });
  });

  it('puts encoded wire into the callback without sending', async () => {
    const user = userEvent.setup();
    const onPutInMessage = vi.fn();
    render(<SarnegComposeModal open onClose={() => undefined} onPutInMessage={onPutInMessage} />);
    await user.type(screen.getByLabelText('sarneg.compose.plain'), '17S 4823');
    await user.click(screen.getByRole('button', { name: 'sarneg.compose.putInMessage' }));
    expect(onPutInMessage).toHaveBeenCalledWith('[SARNEG] LRs KSAC');
  });

  it('shows licensed banner when blocked', () => {
    useSarnegStore.getState().setLicensedBlocked(true);
    render(<SarnegComposeModal open onClose={() => undefined} onPutInMessage={() => undefined} />);
    expect(screen.getByText('sarneg.licensedDisabled')).toBeInTheDocument();
  });
});
