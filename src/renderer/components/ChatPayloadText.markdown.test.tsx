import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatPayloadText } from './ChatPayloadText';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  Object.defineProperty(window, 'electronAPI', {
    value: {
      chat: {
        linkPreview: {
          fetch: vi.fn().mockResolvedValue(null),
        },
      },
    },
    writable: true,
    configurable: true,
  });
});

describe('ChatPayloadText markdown', () => {
  it('renders bold italic strike and code after plain-text segmentation', () => {
    const { container } = render(
      <ChatPayloadText text="**bold** *italic* ~~strike~~ `code`" query="" />,
    );
    expect(container.querySelector('strong')?.textContent).toBe('bold');
    expect(container.querySelector('em')?.textContent).toBe('italic');
    expect(container.querySelector('s')?.textContent).toBe('strike');
    expect(container.querySelector('code')?.textContent).toBe('code');
  });

  it('keeps HTML-looking markdown payload as text nodes', () => {
    const { container } = render(
      <ChatPayloadText text={'<img src=x onerror=alert(1)> **safe**'} query="" />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('strong')?.textContent).toBe('safe');
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('highlights search matches inside markdown text nodes', () => {
    const { container } = render(<ChatPayloadText text="**hello world**" query="world" />);
    expect(container.querySelector('strong')).toBeTruthy();
    expect(container.querySelector('mark')?.textContent).toBe('world');
  });

  it('renders [label](https://...) markdown links alongside bare URLs without stray brackets', () => {
    const { container } = render(
      <ChatPayloadText
        text="See [Mesh Docs](https://example.com/docs) and https://example.org/status"
        query=""
      />,
    );
    const anchors = Array.from(container.querySelectorAll('a'));
    expect(anchors).toHaveLength(2);
    expect(anchors[0]?.textContent).toBe('Mesh Docs');
    expect(anchors[0]?.getAttribute('href')).toBe('https://example.com/docs');
    expect(anchors[1]?.textContent).toBe('https://example.org/status');
    expect(anchors[1]?.getAttribute('href')).toBe('https://example.org/status');
    expect(container.textContent).not.toContain('[Mesh Docs](');
    expect(container.textContent).not.toContain(')');
  });

  it('does not italicize mid-word underscores inside ChatPayloadText', () => {
    const { container } = render(<ChatPayloadText text="check mesh_client_v2 status" query="" />);
    expect(container.querySelector('em')).toBeNull();
    expect(container.textContent).toContain('mesh_client_v2');
  });

  it('suppresses automatic HTTPS link preview fetches on [SARNEG] messages', () => {
    const fetchMock = vi.mocked(window.electronAPI.chat.linkPreview.fetch);
    fetchMock.mockClear();
    render(
      <ChatPayloadText
        text="[SARNEG] KB.BLH, -LBH.CGBH https://www.openstreetmap.org/?mlat=KB.BLH&mlon=-LBH.CGBH"
        query=""
      />,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
