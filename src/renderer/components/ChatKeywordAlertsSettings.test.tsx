/**
 * @vitest-environment jsdom
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../lib/i18n';
import { mockConsoleWarn } from '../lib/vitestConsoleMock';
import { ChatKeywordAlertsSettings } from './ChatKeywordAlertsSettings';

describe('ChatKeywordAlertsSettings', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    vi.mocked(window.electronAPI.appSettings.set).mockReset().mockResolvedValue({ changes: 1 });
  });

  it('logs its own log id and shows an error when saving rules fails', async () => {
    const warn = mockConsoleWarn();
    try {
      vi.mocked(window.electronAPI.appSettings.set).mockRejectedValueOnce(new Error('disk full'));
      const user = userEvent.setup();
      render(<ChatKeywordAlertsSettings />);

      await user.type(
        screen.getByRole('textbox', { name: 'Keyword or regular expression for message alert' }),
        'colorado',
      );
      await user.click(screen.getByRole('button', { name: 'Add keyword alert rule' }));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(
          'Could not save the keyword alert rules.',
        );
      });
      expect(warn.spy).toHaveBeenCalledWith(
        expect.stringContaining('mcL1671 [ChatKeywordAlerts] save failed'),
      );
      expect(warn.spy).not.toHaveBeenCalledWith(expect.stringContaining('mcL0441'));
    } finally {
      warn.restore();
    }
  });
});
