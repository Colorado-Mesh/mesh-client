import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { mockConsoleWarn } from '../lib/vitestConsoleMock';
import QrCodeImage from './QrCodeImage';

describe('QrCodeImage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders an SVG data-URL image with an opaque white background', async () => {
    render(<QrCodeImage value="lxm://contact/aa" />);
    const img = await screen.findByRole('img', { name: 'qrIngest.qrImageAlt' });
    const src = img.getAttribute('src') ?? '';
    expect(src.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    const svg = decodeURIComponent(src.slice(src.indexOf(',') + 1));
    expect(svg).toMatch(/^<svg\b[^>]*><rect width="100%" height="100%" fill="#ffffff"\/>/);
  });

  it('renders a placeholder, not an error, for an empty value', () => {
    render(<QrCodeImage value="" />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('surfaces encode failures for payloads over QR capacity', async () => {
    const { spy: warn } = mockConsoleWarn();
    render(<QrCodeImage value={'x'.repeat(8000)} />);
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('qrIngest.encodeFailed');
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('mcL0506 [QrCodeImage] encode failed'),
      expect.anything(),
    );
  });
});
