/**
 * @vitest-environment jsdom
 */
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import RngitCodePreview from './RngitCodePreview';

describe('RngitCodePreview', () => {
  it('highlights a known file type without changing its text', async () => {
    const { container } = render(
      <RngitCodePreview path="src/app.ts" text={'const answer = 42;\n'} />,
    );
    await waitFor(() => {
      expect(container.querySelector('.hljs-keyword')).toBeTruthy();
    });
    expect(container.querySelector('pre')?.textContent).toBe('const answer = 42;\n');
  });

  it('shows plain text for unknown file types and appends the truncated marker', () => {
    render(<RngitCodePreview path="LICENSE" text="plain text" truncated />);
    expect(screen.getByText(/plain text/)).toBeTruthy();
    expect(screen.getByText(/rngit\.truncated/)).toBeTruthy();
  });
});
