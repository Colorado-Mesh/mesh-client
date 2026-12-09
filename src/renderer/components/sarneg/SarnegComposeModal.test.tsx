import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { decodeSarneg } from '@/renderer/lib/sarneg/codec';
import { __resetSarnegStoreForTests } from '@/renderer/stores/sarnegStore';

import { SarnegComposeModal } from './SarnegComposeModal';
import { SarnegDecodedMapButton } from './SarnegDecodedMapButton';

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
    render(
      <SarnegComposeModal
        open
        licensedBlocked
        onClose={() => undefined}
        onPutInMessage={() => undefined}
      />,
    );
    expect(screen.getByText('sarneg.licensedDisabled')).toBeInTheDocument();
  });

  it('CHAT-13: Add my position emits coordinates without an OSM URL and round-trips to map button', async () => {
    const user = userEvent.setup();
    const onPutInMessage = vi.fn();
    render(
      <SarnegComposeModal
        open
        onClose={() => undefined}
        onPutInMessage={onPutInMessage}
        resolveShareLocation={() => Promise.resolve({ lat: 40.015, lon: -105.2705 })}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'sarneg.compose.addPosition' }));
    await user.click(screen.getByRole('button', { name: 'sarneg.compose.putInMessage' }));

    expect(onPutInMessage).toHaveBeenCalledTimes(1);
    const wire = onPutInMessage.mock.calls[0]?.[0] as string;
    expect(wire).toMatch(/^\[SARNEG\] /);
    expect(wire).not.toMatch(/https?:\/\//i);
    expect(wire).not.toContain('openstreetmap.org');

    const decoded = decodeSarneg(wire, 'BLACKHORSE');
    const { container } = render(
      <SarnegDecodedMapButton decodedText={decoded} sardotOrigin={null} />,
    );
    const link = container.querySelector('a');
    expect(link?.getAttribute('href')).toContain('mlat=40.015');
    expect(link?.getAttribute('href')).toContain('mlon=-105.2705');
  });
});
