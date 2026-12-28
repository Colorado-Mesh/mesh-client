import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { installDevElectronApiStubIfNeeded } from '@/renderer/lib/devElectronApiStub';
import { subscribeOpenSettingRequests } from '@/renderer/lib/openSettingRequest';

import { ChatPayloadText } from './ChatPayloadText';

const mockFetch = vi.fn();

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mockFetch.mockClear();
  Object.defineProperty(window, 'electronAPI', {
    value: { chat: { linkPreview: { fetch: mockFetch } } },
    writable: true,
    configurable: true,
  });
});

describe('ChatPayloadText', () => {
  it('renders plain text', () => {
    render(<ChatPayloadText text="hello world" query="" />);
    expect(screen.getByText(/hello world/)).toBeInTheDocument();
  });

  it('automatically loads a MeshCore Open g:GIFID', () => {
    render(<ChatPayloadText text="g:a5viI92PAF89q" query="" />);
    const img = screen.getByRole('img', { name: 'GIF' });
    expect(img).toHaveAttribute('src', 'https://media.giphy.com/media/a5viI92PAF89q/giphy.gif');
    expect(screen.getByRole('link')).toHaveAttribute(
      'href',
      'https://giphy.com/gifs/a5viI92PAF89q',
    );
  });

  it('keeps overflow contact tuples visible instead of consuming a location card', () => {
    const key = 'a'.repeat(64);
    const tuples = Array.from({ length: 5 }, (_, index) => `<${key}:1:Place ${index}>`).join(' ');
    render(
      <ChatPayloadText
        text={`📍 Shared location: 39.7392, -104.9903\n${tuples}`}
        query=""
        contactTuplesEnabled
        onAddContactCard={() => true}
      />,
    );
    expect(screen.queryByRole('img', { name: 'Shared location map tile' })).toBeNull();
    expect(screen.getByText(/Place 4/)).toBeInTheDocument();
  });

  it('renders contact cards alongside a structured GIF message', () => {
    const key = 'a'.repeat(64);
    render(
      <ChatPayloadText
        text={`g:a5viI92PAF89q <${key}:1:Roseville>`}
        query=""
        contactTuplesEnabled
        onAddContactCard={() => true}
      />,
    );
    expect(screen.getByTestId('chat-contact-card')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'GIF' })).toBeInTheDocument();
  });

  it('automatically loads a replacement Giphy resource', () => {
    const { rerender } = render(<ChatPayloadText text="g:a5viI92PAF89q" query="" />);
    expect(screen.getByRole('img', { name: 'GIF' })).toHaveAttribute(
      'src',
      expect.stringContaining('a5viI92PAF89q'),
    );

    rerender(
      <ChatPayloadText text="https://giphy.com/gifs/another-title-Kx82Lvb7wcYNO" query="" />,
    );
    expect(screen.getByRole('img', { name: 'GIF' })).toHaveAttribute(
      'src',
      expect.stringContaining('Kx82Lvb7wcYNO'),
    );
  });

  it('automatically loads shared location tiles', () => {
    render(
      <ChatPayloadText
        text={
          '📍 Shared location: 39.7392, -104.9903\nhttps://www.openstreetmap.org/?mlat=39.7392&mlon=-104.9903'
        }
        query=""
      />,
    );
    expect(screen.getByText(/39\.7392, -104\.9903/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open in Maps' })).toHaveAttribute(
      'href',
      'https://www.openstreetmap.org/?mlat=39.7392&mlon=-104.9903',
    );
    const tile = screen.getByRole('img', { name: 'Shared location map tile' });
    expect(tile.getAttribute('src')).toContain('mesh-tiles://osm/');
  });

  it('leaves the map tile out of a LocationCard on the plain-browser dev bridge', () => {
    // @ts-expect-error test setup: no preload, as in a plain browser tab
    delete window.electronAPI;
    vi.stubEnv('DEV', true);
    try {
      expect(installDevElectronApiStubIfNeeded()).toBe(true);
      render(
        <ChatPayloadText
          text={
            '📍 Shared location: 39.7392, -104.9903' +
            String.fromCharCode(10) +
            'https://www.openstreetmap.org/?mlat=39.7392&mlon=-104.9903'
          }
          query=""
        />,
      );
      expect(screen.queryByRole('img', { name: 'Shared location map tile' })).toBeNull();
      expect(screen.getByRole('link', { name: 'Open in Maps' })).toBeInTheDocument();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('LocationCard has no axe violations for cyan card contrast', async () => {
    const { container } = render(
      <ChatPayloadText
        text={
          '📍 Shared location: 39.7392, -104.9903\nhttps://www.openstreetmap.org/?mlat=39.7392&mlon=-104.9903'
        }
        query=""
      />,
    );
    hydrateAxeThemeColors(document.documentElement);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders URLs as clickable links', () => {
    mockFetch.mockResolvedValue(null);
    render(<ChatPayloadText text="see https://example.com out" query="" />);
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', 'https://example.com');
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.queryByRole('button', { name: /Load remote content/ })).toBeNull();
    expect(mockFetch).toHaveBeenCalledWith('https://example.com');
  });

  it('does not fetch HTTP links automatically', () => {
    render(<ChatPayloadText text="http://example.com" query="" />);
    expect(screen.getByRole('link')).toHaveAttribute('href', 'http://example.com');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('does not leave an unhandled rejection when a link-preview fetch fails', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    mockFetch.mockRejectedValue(new Error('preview failed'));
    try {
      render(<ChatPayloadText text="see https://example.com out" query="" />);
      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalledWith('https://example.com');
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('shows preview card when fetch returns metadata', async () => {
    mockFetch.mockResolvedValue({
      title: 'Example Site',
      description: 'A great example',
      image: 'https://example.com/img.png',
    });
    render(<ChatPayloadText text="see https://example.com" query="" />);
    await waitFor(() => {
      expect(screen.getByText('Example Site')).toBeInTheDocument();
      expect(screen.getByText('A great example')).toBeInTheDocument();
      expect(screen.getByText('example.com')).toBeInTheDocument();
    });
  });

  it('renders direct image URLs as a large inline embed', async () => {
    mockFetch.mockResolvedValue({
      title: 'photo.jpg',
      image: 'data:image/jpeg;base64,abc',
      kind: 'image',
    });
    render(<ChatPayloadText text="https://cdn.example.com/photo.jpg" query="" />);
    await waitFor(() => {
      const img = screen.getByRole('img', { name: 'Image: photo.jpg' });
      expect(img).toHaveAttribute('src', 'data:image/jpeg;base64,abc');
      expect(img.className).toContain('max-h-64');
    });
    expect(screen.getByRole('link', { name: 'Image: photo.jpg' })).toHaveAttribute(
      'href',
      'https://cdn.example.com/photo.jpg',
    );
    expect(screen.queryByText('cdn.example.com')).not.toBeInTheDocument();
  });

  it('keeps YouTube-style page previews as the compact card', async () => {
    mockFetch.mockResolvedValue({
      title: 'Never Gonna Give You Up',
      description: 'Rick Astley',
      image: 'data:image/jpeg;base64,thumb',
    });
    const { container } = render(
      <ChatPayloadText text="https://www.youtube.com/watch?v=dQw4w9WgXcQ" query="" />,
    );
    await waitFor(() => {
      expect(screen.getByText('Never Gonna Give You Up')).toBeInTheDocument();
      expect(screen.getByText('Rick Astley')).toBeInTheDocument();
      expect(screen.getByText('www.youtube.com')).toBeInTheDocument();
    });
    const thumb = container.querySelector('img');
    expect(thumb).toHaveAttribute('src', 'data:image/jpeg;base64,thumb');
    expect(thumb?.className).toContain('h-16');
  });

  it('hides preview card when fetch returns null', async () => {
    mockFetch.mockResolvedValue(null);
    render(<ChatPayloadText text="see https://example.com" query="" />);
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith('https://example.com');
    });
    expect(screen.queryByText('example.com')).not.toBeInTheDocument();
  });

  it('shows no image element when preview has no image', async () => {
    mockFetch.mockResolvedValue({ title: 'No Image', description: 'text only' });
    const { container } = render(<ChatPayloadText text="https://example.com" query="" />);
    await waitFor(() => {
      expect(screen.getByText('No Image')).toBeInTheDocument();
    });
    expect(container.querySelector('img')).not.toBeInTheDocument();
  });

  it('calls fetch for each unique URL in a message', async () => {
    mockFetch.mockResolvedValue(null);
    render(<ChatPayloadText text="go to https://example.com and https://other.org" query="" />);
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
    expect(mockFetch).toHaveBeenCalledWith('https://example.com');
    expect(mockFetch).toHaveBeenCalledWith('https://other.org');
  });

  it('calls onContentResize when link preview mounts', async () => {
    const onContentResize = vi.fn();
    mockFetch.mockResolvedValue({ title: 'Example Site', description: 'desc' });
    render(
      <ChatPayloadText text="see https://example.com" query="" onContentResize={onContentResize} />,
    );
    await waitFor(() => {
      expect(screen.getByText('Example Site')).toBeInTheDocument();
    });
    expect(onContentResize).toHaveBeenCalled();
  });

  it('routes content resize through the stable row callback when rowIndex is provided', async () => {
    const onContentResize = vi.fn();
    const onRowContentResize = vi.fn();
    mockFetch.mockResolvedValue({ title: 'Example Site', description: 'desc' });
    render(
      <ChatPayloadText
        text="see https://example.com"
        query=""
        rowIndex={7}
        onContentResize={onContentResize}
        onRowContentResize={onRowContentResize}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText('Example Site')).toBeInTheDocument();
    });
    expect(onRowContentResize).toHaveBeenCalledWith(7);
    expect(onContentResize).not.toHaveBeenCalled();
  });

  it('renders kind:image embeds without a path extension', async () => {
    mockFetch.mockResolvedValue({
      title: 'abc123',
      image: 'data:image/jpeg;base64,abc',
      kind: 'image',
    });
    render(<ChatPayloadText text="https://cdn.example.com/media/abc123" query="" />);
    await waitFor(() => {
      expect(screen.getByRole('img', { name: 'Image: abc123' })).toBeInTheDocument();
    });
    expect(screen.queryByText('cdn.example.com')).not.toBeInTheDocument();
  });

  describe('Mesh-Mapper drone reports', () => {
    const DRONE =
      'Drone: 60:60:1f:f6:d8:bc RSSI:-85 https://maps.google.com/?q=40.453457,-105.084724\r\n' +
      'Pilot: https://maps.google.com/?q=40.453606,-105.086326\r\n';

    it('renders a drone card with OSM links and no link-preview fetch', () => {
      render(<ChatPayloadText text={DRONE} query="" />);
      expect(screen.getByTestId('drone-report-card')).toBeInTheDocument();
      expect(screen.getByText('MAC 60:60:1F:F6:D8:BC')).toBeInTheDocument();
      expect(screen.getByText('RSSI -85 dBm')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open drone location' })).toHaveAttribute(
        'href',
        'https://www.openstreetmap.org/?mlat=40.453457&mlon=-105.084724',
      );
      expect(screen.getByRole('link', { name: 'Open pilot location' })).toBeInTheDocument();
      expect(screen.getByText(/^Pilot .* from drone$/)).toBeInTheDocument();
      expect(screen.getByRole('img', { name: 'Drone detection map tile' })).toHaveAttribute(
        'src',
        expect.stringContaining('mesh-tiles://osm/'),
      );
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('has no axe violations', async () => {
      const { container } = render(<ChatPayloadText text={DRONE} query="" />);
      hydrateAxeThemeColors(document.documentElement);
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  describe('ping-bot signal reports', () => {
    it('adds a chip to a MeshMonitor auto-ack and keeps the text', () => {
      render(<ChatPayloadText text="🤖 Copy, 4 hops at 12:51" query="" />);
      expect(screen.getByText('🤖 Copy, 4 hops at 12:51')).toBeInTheDocument();
      const chip = screen.getByRole('group', { name: 'Signal report' });
      expect(chip).toHaveTextContent('4 hops');
    });

    it('shows SNR, RSSI and path tooltip for meshcore-bot acks', () => {
      render(
        <ChatPayloadText
          text="ack @[bob] | 01,5f (2 hops) | SNR: 15 dB | RSSI: -120 dBm | Received at: 21:25:45"
          query=""
        />,
      );
      const chip = screen.getByRole('group', { name: 'Signal report' });
      expect(chip).toHaveTextContent('2 hops');
      expect(chip).toHaveTextContent('SNR 15 dB');
      expect(chip).toHaveTextContent('RSSI -120 dBm');
      expect(chip).toHaveAttribute('title', 'Path: 01,5f');
      expect(screen.getByLabelText('Mention bob')).toBeInTheDocument();
    });

    it('adds a hop chip to a typed hop report with the place in the tooltip', () => {
      render(<ChatPayloadText text="3 hops to Firestone" query="" />);
      expect(screen.getByText('3 hops to Firestone')).toBeInTheDocument();
      const chip = screen.getByRole('group', { name: 'Signal report' });
      expect(chip).toHaveTextContent('3 hops');
      expect(chip).toHaveAttribute('title', 'From: Firestone');
    });

    it('adds a chip to a client ack line with SNR, RSSI and path', () => {
      render(
        <ChatPayloadText
          text=", ack: SNR 12.2 dB, RSSI -41 dBm, 9 hops via F8F9, D4D4, E2B7"
          query=""
        />,
      );
      const chip = screen.getByRole('group', { name: 'Signal report' });
      expect(chip).toHaveTextContent('9 hops');
      expect(chip).toHaveTextContent('SNR 12.2 dB');
      expect(chip).toHaveTextContent('RSSI -41 dBm');
      expect(chip).toHaveAttribute('title', 'Path: F8F9, D4D4, E2B7');
    });

    it('does not strip a request token from a typed hop report', () => {
      render(<ChatPayloadText text="[1a2b] 6 hops to Parker" query="" />);
      expect(screen.getByText('[1a2b] 6 hops to Parker')).toBeInTheDocument();
    });

    it('leaves non-hop chat alone', () => {
      render(<ChatPayloadText text="6 here. i win" query="" />);
      expect(screen.queryByTestId('signal-report-chip')).toBeNull();
    });

    it('has no axe violations', async () => {
      const { container } = render(
        <ChatPayloadText
          text="Sig @[alice]: heard you at SNR -7.5 | last RSSI -92 dBm, noise -105 dBm"
          query=""
        />,
      );
      hydrateAxeThemeColors(document.documentElement);
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  describe('MeshCore Health Check codes', () => {
    it('labels a code without linking to any instance', () => {
      render(<ChatPayloadText text="MHC-3163e6" query="" />);
      expect(screen.getByText('MHC-3163e6')).toBeInTheDocument();
      const chip = screen.getByRole('group', { name: 'MeshCore Health Check code' });
      expect(chip).toHaveAttribute('data-code', 'MHC-3163E6');
      expect(screen.queryByRole('link')).toBeNull();
    });

    it('ignores codes inside other text', () => {
      render(<ChatPayloadText text="see MHC-ABCDEF" query="" />);
      expect(screen.queryByTestId('health-check-code-chip')).toBeNull();
    });

    it('labels a long code for a configured community prefix', () => {
      render(
        <ChatPayloadText text="CM-FE2FF8514BB6E5E6" query="" healthCheckPrefixes={['MHC', 'CM']} />,
      );
      expect(screen.getByTestId('health-check-code-chip')).toHaveAttribute(
        'data-code',
        'CM-FE2FF8514BB6E5E6',
      );
    });

    it('ignores a code whose prefix is not configured', () => {
      render(<ChatPayloadText text="CM-AF2F88" query="" healthCheckPrefixes={['MHC']} />);
      expect(screen.queryByTestId('health-check-code-chip')).toBeNull();
    });

    it('has no axe violations', async () => {
      const { container } = render(<ChatPayloadText text="MHC-BBFDA0" query="" />);
      hydrateAxeThemeColors(document.documentElement);
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  describe('Colorado-Mesh firmware bot replies', () => {
    it('hides the request token on recognized replies and renders a status card', () => {
      render(
        <ChatPayloadText
          text="[1a2b] CO Bot | up 1d 2h 3m | batt 4012mV 87% | storage 12/256KB | seen 10 sent 4 fail 0"
          query=""
        />,
      );
      expect(screen.queryByText(/\[1a2b\]/)).toBeNull();
      const card = screen.getByRole('group', { name: 'Bot reply' });
      expect(card).toHaveAttribute('data-kind', 'status');
      expect(card).toHaveTextContent('Up 1d 2h 3m');
      expect(card).toHaveTextContent('Battery 4012 mV (87%)');
    });

    it('renders trace hops with per-hop SNR', () => {
      render(
        <ChatPayloadText
          text="[00ff] Trace @[bob] 1a2b3c4d 2h tail 5.25 | 2751@4.00 -> ea4d@-1.25"
          query=""
        />,
      );
      const card = screen.getByRole('group', { name: 'Bot reply' });
      expect(card).toHaveTextContent('2 hops');
      expect(card).toHaveTextContent('2751 4 dB');
      expect(card).toHaveTextContent('ea4d -1.25 dB');
      expect(card).toHaveTextContent('Return SNR 5.25 dB');
    });

    it('renders neighbor rows', () => {
      render(
        <ChatPayloadText
          text="Neighbors: Ridge Rptr -92dBm 5.25 3m, abcd1234 -101dBm -2.00 1h"
          query=""
        />,
      );
      const card = screen.getByRole('group', { name: 'Bot reply' });
      expect(card).toHaveTextContent('2 neighbors');
      expect(card.querySelectorAll('li')).toHaveLength(2);
      expect(card).toHaveTextContent('3m ago');
    });

    it('hides the token on test replies via the signal report parser', () => {
      render(
        <ChatPayloadText
          text="[111b] @[alice] | 2 hops, 2-byte hashes, SNR -1.25 | recv 21:25:45"
          query=""
        />,
      );
      expect(screen.queryByText(/\[111b\]/)).toBeNull();
      expect(screen.getByRole('group', { name: 'Signal report' })).toHaveTextContent('2 hops');
    });

    it('hides the token on unrecognized replies only when the sender is a known bot', () => {
      const { rerender } = render(<ChatPayloadText text="[1a2b] Pong!" query="" />);
      expect(screen.getByText('[1a2b] Pong!')).toBeInTheDocument();
      rerender(<ChatPayloadText text="[1a2b] Pong!" query="" senderIsBot />);
      expect(screen.getByText('Pong!')).toBeInTheDocument();
    });

    it('has no axe violations', async () => {
      const { container } = render(
        <ChatPayloadText
          text="Air: tx 12s rx 340s | rx flood 10 direct 2 | tx flood 3 direct 1"
          query=""
        />,
      );
      hydrateAxeThemeColors(document.documentElement);
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  describe('rncp control messages', () => {
    const REQUEST =
      'Please enable file receiving (rncp) if you use mesh-client: Remote → Settings → Inbound file offers.\n\nmesh-client:request-rncp-receive:v1';
    const HASH = '613023503ca443dfa4099c09dc6f973d';
    const SHARE = `File receiving is enabled. Here is my rncp receive destination.\n${HASH}\n\nmesh-client:rncp-receive-dest:v1:${HASH}`;

    it('hides the request sentinel and shows a chip that opens Remote settings', () => {
      const listener = vi.fn();
      const unsubscribe = subscribeOpenSettingRequests(listener);
      render(<ChatPayloadText text={REQUEST} query="" rncpControlEnabled />);
      expect(screen.getByText('File-receive request')).toBeInTheDocument();
      expect(screen.getByText(/Please enable file receiving/)).toBeInTheDocument();
      expect(screen.queryByText(/mesh-client:request-rncp-receive/)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Open Remote inbound file settings' }));
      expect(listener).toHaveBeenCalledWith({ slot: 'Remote', id: 'remote.inbound.mode' });
      unsubscribe();
    });

    it('keeps the plain hash line on a destination share', () => {
      render(<ChatPayloadText text={SHARE} query="" rncpControlEnabled />);
      expect(screen.getByText('Shared file-receive destination')).toBeInTheDocument();
      expect(screen.getByText(new RegExp(HASH))).toBeInTheDocument();
      expect(screen.queryByText(/mesh-client:rncp-receive-dest/)).toBeNull();
    });

    it('shows the message unchanged without a chip when rncp is unsupported', () => {
      render(<ChatPayloadText text={REQUEST} query="" />);
      expect(screen.queryByText('File-receive request')).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Open Remote inbound file settings' }),
      ).toBeNull();
      expect(screen.getByText(/mesh-client:request-rncp-receive:v1/)).toBeInTheDocument();
    });

    it('has no axe violations', async () => {
      const { container } = render(<ChatPayloadText text={REQUEST} query="" rncpControlEnabled />);
      hydrateAxeThemeColors(document.documentElement);
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  it('never offers or fetches a cleartext link preview', () => {
    render(<ChatPayloadText text="see http://example.com" query="" />);
    expect(screen.getByRole('link')).toHaveAttribute('href', 'http://example.com');
    expect(screen.queryByRole('button')).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
