import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HelpTopicDocsLink } from './HelpTopicDocsLink';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

describe('HelpTopicDocsLink', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders a deep link for a mapped connection cause', () => {
    render(<HelpTopicDocsLink topicId="serial_permission" />);
    const link = screen.getByRole('link', { name: 'help.knownSolution' });
    expect(link.getAttribute('href')).toContain('linux-serial-port-access-denied');
  });

  it('renders nothing when the topic is unmapped', () => {
    const { container } = render(<HelpTopicDocsLink topicId="log:unmapped-category-xyz" />);
    expect(container).toBeEmptyDOMElement();
  });
});
