import { Mesh } from '@meshtastic/protobufs';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { MESHTASTIC_PAYLOAD_LIMIT } from '@/renderer/lib/chatComposerLimits';
import {
  draftsStorageKey,
  FLOOD_SCOPE_OVERRIDE_UNSCOPED,
  floodScopeOverridesStorageKey,
  loadDraftsInitial,
  loadFloodScopeOverridesInitial,
  saveDraft,
  saveFloodScopeOverride,
} from '@/renderer/lib/chatPanelProtocolStorage';
import { resetLateSendOutcomesForTests } from '@/renderer/lib/lateSendOutcomes';
import { meshcoreChannelScopeKey } from '@/renderer/lib/meshcoreChannelScope';
import { resetMeshcoreSendRateForTests } from '@/renderer/lib/meshcoreSendRateNotice';
import { resetMeshtasticTextSendPacingForTests } from '@/renderer/lib/meshtasticTextSendPacing';
import { registerMeshtasticSession } from '@/renderer/lib/sessions/meshtasticSession';
import { MESHTASTIC_TEXT_CHUNK_SEND_INTERVAL_MS } from '@/renderer/lib/timeConstants';
import { useReticulumVoiceMemoStore } from '@/renderer/stores/reticulumVoiceMemoStore';
import { __resetSarnegStoreForTests } from '@/renderer/stores/sarnegStore';
import type { OutboxEntry, OutboxEntryInput } from '@/shared/electron-api.types';

import { ChatComposer } from './ChatComposer';
import { ToastProvider } from './Toast';

function outboxEntryFromInput(id: number, entry: OutboxEntryInput): OutboxEntry {
  return {
    id,
    protocol: entry.protocol,
    viewKey: entry.viewKey,
    channel: entry.channel,
    toNode: entry.toNode,
    payload: entry.payload,
    replyId: entry.replyId,
    status: entry.status,
    error: entry.error,
    attemptCount: 0,
    nextRetryAt: entry.nextRetryAt,
    createdAt: 1,
    updatedAt: 1,
    groupId: entry.groupId,
    groupIndex: entry.groupIndex,
    groupTotal: entry.groupTotal,
    priority: entry.priority ?? 'normal',
    identityId: entry.identityId,
  };
}

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      const map: Record<string, string> = {
        'chatPanel.composePlaceholderDefault': 'Type a message…',
        'chatPanel.composePlaceholderConnectFirst': 'Connect to send',
        'chatPanel.sendButton': 'Send',
        'chatPanel.sendButtonSending': 'Sending…',
        'chatPanel.sendFailed': 'Send failed',
        'chatPanel.sendErrors.notConnected': 'Not connected — connect the radio and try again.',
        'roomsPanel.postFailed': 'Failed to post to room',
        'chatPanel.emojiButton': 'Emoji',
        'chatPanel.insertEmoji': 'Insert emoji',
        'chatPanel.markdownToolbar': 'Markdown formatting',
        'chatPanel.markdownBold': 'Bold',
        'chatPanel.markdownItalic': 'Italic',
        'chatPanel.markdownStrike': 'Strikethrough',
        'chatPanel.markdownCode': 'Code',
        'chatPanel.markdownLink': 'Link',
        'chatPanel.cancelReply': 'Cancel reply',
        'chatPanel.queueButton': 'Queue',
        'chatPanel.replyingTo': 'Replying to',
        'chatPanel.composeLimit.limitHint': `Up to ${opts?.limit} characters per message.`,
        'chatPanel.composeLimit.limitHintSingle': `Up to ${opts?.limit} characters. Single packet.`,
        'chatPanel.composeLimit.splitHint': 'Sent as separate packets labeled [1/N], [2/N], …',
        'chatPanel.composeLimit.meshcoreSingleNotice.title': 'Message too long for MeshCore',
        'chatPanel.composeLimit.meshcoreSingleNotice.hint':
          'MeshCore sends one packet per message; longer messages can’t be sent.',
        'chatPanel.meshcoreFastSend.warning':
          'You’re sending faster than the mesh can relay. Leave a few seconds between messages.',
        'common.dismiss': 'Dismiss',
        'chatPanel.meshcoreGifButton': 'Insert Giphy GIF',
        'chatPanel.meshcoreGifPlaceholder': 'Giphy URL or id',
        'chatPanel.meshcoreGifSend': 'Send GIF',
        'chatPanel.shareLocation': 'Share location',
        'chatPanel.shareLocationLabel': 'Location',
        'chatPanel.sarnegCompose': 'SARNEG encode',
        'chatPanel.sarnegComposeHint': 'Encode numbers with your SARNEG code word before sending',
        'chatPanel.sarnegModeOn': 'Turn off SARNEG encoding',
        'chatPanel.sarnegModeBadge': 'SARNEG',
        'chatPanel.sarnegPreviewEmpty': 'Type a message to preview the encoded version',
        'chatPanel.sarnegNothingToEncode':
          'Nothing to encode yet — SARNEG only swaps digits for letters',
        'chatPanel.sarnegNoWord': 'No code word set — open SARNEG settings',
        'chatPanel.sarnegEncodeFailed':
          'Could not encode with SARNEG — check the code word and try again',
        'sarneg.compose.preview': 'Goes out as',
        'sarneg.compose.addPosition': 'Add my position',
        'sarneg.compose.addSardot': 'Add SARDOT from my position',
        'sarneg.compose.needWord': 'Set a code word in App → SARNEG first',
        'sarneg.compose.needSardot': 'Set a SARDOT reference point in settings first',
        'sarneg.compose.needPosition': 'Position unavailable',
        'sarneg.compose.openSettings': 'Open SARNEG settings',
        'chatPanel.floodScopeOverrideDefault': 'Default scope',
        'chatPanel.floodScopeOverrideUnscoped': 'Unscoped',
        'chatPanel.floodScopeOverrideAria': 'Per-channel flood scope override',
        'chatPanel.floodScopeOverrideMenuButton': 'Change flood scope for this channel',
        'chatPanel.floodScopeOverrideHint': 'Remembered per channel.',
        'chatPanel.floodScopeOverrideCustom': 'Custom scope…',
        'chatPanel.floodScopeOverrideCustomLabel': 'Custom flood scope hashtag',
        'chatPanel.floodScopeOverrideCustomPlaceholder': '#metro',
        'chatPanel.floodScopeOverrideCustomApply': 'Use scope',
        'chatPanel.floodScopeOverrideCustomInvalid': 'Enter a valid region hashtag',
        'common.cancel': 'Cancel',
        'chatPanel.sendLater': 'Send later',
        'chatPanel.sendMenuButton': 'Send options',
        'chatPanel.scheduleSend': 'Schedule send',
        'chatPanel.scheduleSendTitle': 'Schedule message',
        'chatPanel.scheduleSendWhen': 'Send at',
        'chatPanel.scheduleSendHint':
          'Open Send options and choose Send later. Scheduled messages are saved on this device.',
        'chatPanel.scheduleSendConfirm': 'Schedule',
        'chatPanel.scheduleSendPreset15m': 'In 15 minutes',
        'chatPanel.scheduleSendPreset1h': 'In 1 hour',
        'chatPanel.scheduleSendPresetTomorrow': 'Tomorrow 9:00',
        'chatPanel.scheduleSendFailed': 'Could not save the scheduled message. Try again.',
        'chatPanel.voiceMemo.recordAria': 'Record voice memo',
        'chatPanel.voiceMemo.sendAria': 'Send voice memo',
        'chatPanel.voiceMemo.recordTooltip': 'Record voice memo tooltip',
        'chatPanel.voiceMemo.sendTooltip': 'Send voice memo tooltip',
      };
      if (key === 'chatPanel.voiceMemo.sendAriaWithElapsed') {
        return `Send voice memo (${opts?.seconds}s recorded)`;
      }
      if (key === 'chatPanel.composeLimit.approaching') {
        return `${opts?.count} / ${opts?.limit}`;
      }
      if (key === 'chatPanel.composeLimit.split') {
        return `${opts?.count} characters · ${opts?.parts} messages`;
      }
      if (key === 'chatPanel.composeLimit.overMax') {
        return `Too long — maximum ${opts?.totalMax} characters (${opts?.maxParts} messages)`;
      }
      if (key === 'chatPanel.composeLimit.overMaxSingle') {
        return `Too long — MeshCore sends one packet per message (max ${opts?.limit} characters)`;
      }
      if (key === 'chatPanel.composeLimit.meshcoreSingleNotice.body') {
        return `MeshCore sends each message as a single radio packet (up to ${opts?.limit} characters). Longer messages are dropped in parts, so mesh-client doesn't split them.`;
      }
      if (key === 'chatPanel.composeLimit.sendParts') {
        return `Send ${opts?.count} parts`;
      }
      return map[key] ?? key;
    },
  }),
}));

const SINGLE_PACKET_HINT = 'MeshCore sends one packet per message; longer messages can’t be sent.';

describe('ChatComposer', () => {
  beforeEach(() => {
    localStorage.clear();
    resetMeshtasticTextSendPacingForTests();
    resetMeshcoreSendRateForTests();
    resetLateSendOutcomesForTests();
  });

  it('shows markdown toolbar and wraps the selected text', async () => {
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="channel:0"
        isConnected
        onSendChunk={vi.fn().mockResolvedValue(undefined)}
        payloadLimit={MESHTASTIC_PAYLOAD_LIMIT}
        showMacros={false}
      />,
    );
    expect(screen.getByTestId('chat-markdown-toolbar')).toBeInTheDocument();
    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox');
    await user.click(textarea);
    await user.type(textarea, 'hello');
    textarea.setSelectionRange(0, 5);
    await user.click(screen.getByRole('button', { name: 'Bold' }));
    expect(textarea).toHaveValue('**hello**');
  });

  it('hides the SARNEG encode toggle unless the App setting is on', () => {
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="channel:0"
        isConnected
        onSendChunk={vi.fn().mockResolvedValue(undefined)}
        payloadLimit={MESHTASTIC_PAYLOAD_LIMIT}
        showMacros={false}
      />,
    );
    expect(screen.queryByRole('button', { name: 'SARNEG encode' })).not.toBeInTheDocument();
  });

  it('encodes the plain draft once on send while SARNEG mode is on', async () => {
    localStorage.setItem('mesh-client:appSettings', JSON.stringify({ sarnegComposeEnabled: true }));
    __resetSarnegStoreForTests({ primary: 'BLACKHORSE' });
    const user = userEvent.setup();
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="channel:0"
        isConnected
        onSendChunk={onSendChunk}
        payloadLimit={MESHTASTIC_PAYLOAD_LIMIT}
        showMacros={false}
      />,
    );

    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox');
    await user.type(textarea, '17S 4823');
    await user.click(screen.getByRole('button', { name: 'SARNEG encode' }));

    // Draft itself stays plain; the preview shows what will actually go out.
    expect(textarea).toHaveValue('17S 4823');
    expect(screen.getByText('LR')).toBeInTheDocument();
    expect(screen.getByText('KSAC')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledWith('[SARNEG] LRs KSAC', expect.anything());
    });
    expect(onSendChunk).toHaveBeenCalledTimes(1);
  });

  it('appends tapped coordinates to the SARNEG draft instead of starting a new line', async () => {
    localStorage.setItem('mesh-client:appSettings', JSON.stringify({ sarnegComposeEnabled: true }));
    __resetSarnegStoreForTests({ primary: 'BLACKHORSE' });
    const user = userEvent.setup();
    let n = 0;
    const resolveShareLocation = vi.fn(() =>
      Promise.resolve({ lat: 40 + n++ * 0.01, lon: -105.27 }),
    );
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="channel:0"
        isConnected
        onSendChunk={vi.fn().mockResolvedValue(undefined)}
        payloadLimit={MESHTASTIC_PAYLOAD_LIMIT}
        showMacros={false}
        resolveShareLocation={resolveShareLocation}
      />,
    );

    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox');
    await user.type(textarea, 'Team');
    await user.click(screen.getByRole('button', { name: 'SARNEG encode' }));
    await user.click(screen.getByRole('button', { name: 'Add my position' }));
    await waitFor(() => {
      expect(textarea.value).toBe('Team 40.00000, -105.27000');
    });
    await user.click(screen.getByRole('button', { name: 'Add my position' }));
    await waitFor(() => {
      expect(textarea.value).toBe('Team 40.00000, -105.27000 40.01000, -105.27000');
    });
  });

  it('appends a SARDOT fragment after tapped coordinates on the same line', async () => {
    localStorage.setItem('mesh-client:appSettings', JSON.stringify({ sarnegComposeEnabled: true }));
    __resetSarnegStoreForTests({
      primary: 'BLACKHORSE',
      sardot: { lat: 40, lon: -105.27 },
    });
    const user = userEvent.setup();
    const resolveShareLocation = vi.fn(() => Promise.resolve({ lat: 40.01, lon: -105.27 }));
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="channel:0"
        isConnected
        onSendChunk={vi.fn().mockResolvedValue(undefined)}
        payloadLimit={MESHTASTIC_PAYLOAD_LIMIT}
        showMacros={false}
        resolveShareLocation={resolveShareLocation}
      />,
    );

    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox');
    await user.type(textarea, 'Team');
    await user.click(screen.getByRole('button', { name: 'SARNEG encode' }));
    await user.click(screen.getByRole('button', { name: 'Add my position' }));
    await waitFor(() => {
      expect(textarea.value).toContain('40.01000, -105.27000');
    });
    await user.click(screen.getByRole('button', { name: 'Add SARDOT from my position' }));
    await waitFor(() => {
      expect(textarea.value).toMatch(/^Team 40\.01000, -105\.27000 sardot \d{3} /);
    });
  });

  it('sends the plain draft when SARNEG mode is off', async () => {
    localStorage.setItem('mesh-client:appSettings', JSON.stringify({ sarnegComposeEnabled: true }));
    __resetSarnegStoreForTests({ primary: 'BLACKHORSE' });
    const user = userEvent.setup();
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="channel:0"
        isConnected
        onSendChunk={onSendChunk}
        payloadLimit={MESHTASTIC_PAYLOAD_LIMIT}
        showMacros={false}
      />,
    );

    await user.type(screen.getByRole('textbox'), '17S 4823');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledWith('17S 4823', expect.anything());
    });
  });

  it('warns when SARNEG mode has no encodable digits', async () => {
    localStorage.setItem('mesh-client:appSettings', JSON.stringify({ sarnegComposeEnabled: true }));
    __resetSarnegStoreForTests({ primary: 'BLACKHORSE' });
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="channel:0"
        isConnected
        onSendChunk={vi.fn().mockResolvedValue(undefined)}
        payloadLimit={MESHTASTIC_PAYLOAD_LIMIT}
        showMacros={false}
      />,
    );

    await user.type(screen.getByRole('textbox'), 'hello there');
    await user.click(screen.getByRole('button', { name: 'SARNEG encode' }));
    expect(
      screen.getByText('Nothing to encode yet — SARNEG only swaps digits for letters'),
    ).toBeInTheDocument();
  });

  it('has no axe violations when connected', async () => {
    const { container } = render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no axe violations with SARNEG mode active', async () => {
    localStorage.setItem('mesh-client:appSettings', JSON.stringify({ sarnegComposeEnabled: true }));
    __resetSarnegStoreForTests({ primary: 'BLACKHORSE' });
    const user = userEvent.setup();
    const { container } = render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="channel:0"
        isConnected
        onSendChunk={vi.fn().mockResolvedValue(undefined)}
        payloadLimit={MESHTASTIC_PAYLOAD_LIMIT}
        showMacros={false}
      />,
    );
    await user.type(screen.getByRole('textbox'), '17S 4823');
    await user.click(screen.getByRole('button', { name: 'SARNEG encode' }));
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('keeps the SARNEG toggle foreground theme-independent under a light custom theme', async () => {
    localStorage.setItem('mesh-client:appSettings', JSON.stringify({ sarnegComposeEnabled: true }));
    // appBg is user-customizable; a light override must not wash out the amber fill.
    localStorage.setItem('mesh-client:themeColors', JSON.stringify({ appBg: '#475569' }));
    __resetSarnegStoreForTests({ primary: 'BLACKHORSE' });
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="channel:0"
        isConnected
        onSendChunk={vi.fn().mockResolvedValue(undefined)}
        payloadLimit={MESHTASTIC_PAYLOAD_LIMIT}
        showMacros={false}
      />,
    );

    const toggle = screen.getByRole('button', { name: 'SARNEG encode' });
    expect(toggle.className).toContain('text-orange-300');
    expect(toggle.className).not.toContain('text-app-bg');

    await user.click(toggle);
    expect(toggle.className).toContain('bg-orange-500');
    expect(toggle.className).toContain('text-ink-950');
    expect(toggle.className).not.toContain('text-app-bg');
  });

  it('has no axe violations with the meshcore over-limit callout visible', async () => {
    const { container } = render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(200) } });
    await screen.findByRole('note');
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no axe violations with the fast-send advisory visible', async () => {
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    const { container } = render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
      />,
    );
    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, { target: { value: 'first' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledTimes(1);
    });
    fireEvent.change(textarea, { target: { value: 'second' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByRole('status');
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  describe('actionSlot', () => {
    const emergencySlot = (
      <button
        type="button"
        aria-label="Open emergency report"
        className="flex h-[2.625rem] min-w-[2.625rem] shrink-0 items-center justify-center rounded-lg border border-red-600/70 bg-red-950/50 px-2.5 text-red-300 transition-colors hover:bg-red-900/60 hover:text-red-200"
      >
        <svg aria-hidden className="h-4 w-4" />
      </button>
    );

    it.each([false, true])(
      'renders before the Send button (showFloodScopeOverride=%s)',
      (showFloodScopeOverride) => {
        render(
          <ChatComposer
            protocol="meshcore"
            viewKey="ch:0"
            isConnected
            allowOutbox={false}
            showFloodScopeOverride={showFloodScopeOverride}
            actionSlot={emergencySlot}
            onSendChunk={vi.fn().mockResolvedValue(undefined)}
          />,
        );
        const slot = screen.getByRole('button', { name: 'Open emergency report' });
        const send = screen.getByRole('button', { name: 'Send' });
        expect(slot.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      },
    );

    it('renders nothing extra when omitted', () => {
      render(
        <ChatComposer
          protocol="meshcore"
          viewKey="ch:0"
          isConnected
          allowOutbox={false}
          onSendChunk={vi.fn().mockResolvedValue(undefined)}
        />,
      );
      expect(screen.queryByRole('button', { name: 'Open emergency report' })).toBeNull();
    });

    it('has no axe violations with the red emergency action present', async () => {
      const { container } = render(
        <ChatComposer
          protocol="meshtastic"
          viewKey="ch:0"
          isConnected
          allowOutbox={false}
          actionSlot={emergencySlot}
          onSendChunk={vi.fn().mockResolvedValue(undefined)}
        />,
      );
      hydrateAxeThemeColors(container);
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  it('shows the Enter hint until a long limit text takes its place, and the send icon with its label', () => {
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    const hint = screen.getByText('chatPanel.composeHint');
    // Touch keyboards send with their own key; the hint is for hardware keyboards only.
    expect(hint.className).toContain('pointer-coarse:hidden');
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toHaveTextContent('Send');
    expect(send.querySelector('svg')).not.toBeNull();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(140) } });
    expect(screen.getByText('chatPanel.composeHint')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(200) } });
    expect(screen.queryByText('chatPanel.composeHint')).not.toBeInTheDocument();
    // The callout below the row says the same as the info icon.
    expect(screen.queryByLabelText(SINGLE_PACKET_HINT)).not.toBeInTheDocument();
  });

  it('gives a split text the room of the Enter hint, and has no single-packet icon', () => {
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn()}
      />,
    );
    expect(screen.getByText('chatPanel.composeHint')).toBeInTheDocument();
    expect(screen.queryByLabelText(SINGLE_PACKET_HINT)).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(250) } });
    expect(screen.queryByText('chatPanel.composeHint')).not.toBeInTheDocument();
  });

  it('uses the same composer tones for DMs as for channels (no purple)', () => {
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="dm:2"
        isConnected
        isDmMode
        allowOutbox={false}
        onSendChunk={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hi' } });
    expect(screen.getByRole('textbox').className).not.toMatch(/purple/);
    const send = screen.getAllByRole('button').find((b) => b.className.includes('bg-brand-green'));
    expect(send).toBeDefined();
    expect(send?.className).not.toMatch(/purple/);
  });

  it('clears input after successful send', async () => {
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
      />,
    );
    const textarea = screen.getByRole('textbox');
    await user.type(textarea, 'hello room');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledWith('hello room', { replyId: undefined, chunkIndex: 0 });
    });
    expect(textarea).toHaveValue('');
  });

  it('keeps compose focus after Enter-to-send', async () => {
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
      />,
    );
    const textarea = screen.getByRole('textbox');
    await user.type(textarea, 'hello{Enter}');
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledWith('hello', { replyId: undefined, chunkIndex: 0 });
    });
    expect(textarea).toHaveFocus();
    expect(textarea).toHaveValue('');
  });

  it('keeps compose focus after click-to-send', async () => {
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
      />,
    );
    const textarea = screen.getByRole('textbox');
    await user.type(textarea, 'hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledWith('hello', { replyId: undefined, chunkIndex: 0 });
    });
    expect(textarea).toHaveFocus();
    expect(textarea).toHaveValue('');
  });

  it('preserves text typed during an in-flight send', async () => {
    let resolveSend: (() => void) | undefined;
    const onSendChunk = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
      />,
    );
    const textarea = screen.getByRole('textbox');
    await user.type(textarea, 'first');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledTimes(1);
    });
    fireEvent.change(textarea, { target: { value: 'second' } });
    resolveSend?.();
    await waitFor(() => {
      expect(textarea).toHaveValue('second');
    });
    expect(textarea).toHaveFocus();
  });

  it('clears unchanged draft after slow send completes', async () => {
    let resolveSend: (() => void) | undefined;
    const onSendChunk = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
      />,
    );
    const textarea = screen.getByRole('textbox');
    await user.type(textarea, 'slow send');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledTimes(1);
    });
    resolveSend?.();
    await waitFor(() => {
      expect(textarea).toHaveValue('');
    });
    expect(textarea).toHaveFocus();
  });

  it('preserves input and shows error when send fails', async () => {
    const onSendChunk = vi.fn().mockRejectedValue(new Error('timeout'));
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
      />,
    );
    const textarea = screen.getByRole('textbox');
    await user.type(textarea, 'stuck text');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('timeout');
    });
    expect(textarea).toHaveValue('stuck text');
  });

  it('keeps the draft when the composer unmounts and comes back (compact Back to list)', () => {
    localStorage.removeItem(draftsStorageKey('reticulum'));
    const composer = (
      <ChatComposer
        protocol="reticulum"
        viewKey="rrc:hub:#lobby"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn()}
      />
    );
    const first = render(composer);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'half a thought' } });
    first.unmount();

    render(composer);
    expect(screen.getByRole('textbox')).toHaveValue('half a thought');
  });

  it('restores draft when viewKey changes', () => {
    localStorage.setItem(
      draftsStorageKey('meshcore'),
      JSON.stringify({ 'room:42': 'saved draft' }),
    );
    const { rerender } = render(
      <ChatComposer
        protocol="meshcore"
        viewKey="room:42"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn()}
      />,
    );
    expect(screen.getByRole('textbox')).toHaveValue('saved draft');
    rerender(
      <ChatComposer
        protocol="meshcore"
        viewKey="room:99"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn()}
      />,
    );
    expect(screen.getByRole('textbox')).toHaveValue('');
  });

  it('clears the sent text from the origin view when an intercepted send switches views', async () => {
    localStorage.setItem(
      draftsStorageKey('reticulum'),
      JSON.stringify({ 'rrc:hub:@peer': 'reply in progress' }),
    );
    let finishIntercept: (handled: boolean) => void = () => {};
    const props = {
      protocol: 'reticulum' as const,
      isConnected: true,
      allowOutbox: false,
      onSendChunk: vi.fn(),
      onInterceptSend: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finishIntercept = resolve;
          }),
      ),
    };
    const user = userEvent.setup();
    const { rerender } = render(<ChatComposer {...props} viewKey="rrc:hub:#general" />);
    await user.type(screen.getByRole('textbox'), '/msg peer hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    // The send handler opens the DM view before it resolves (RRC /msg).
    rerender(<ChatComposer {...props} viewKey="rrc:hub:@peer" />);
    await act(async () => {
      finishIntercept(true);
      await Promise.resolve();
    });

    expect(loadDraftsInitial('reticulum')['rrc:hub:#general']).toBeUndefined();
    expect(screen.getByRole('textbox')).toHaveValue('reply in progress');
  });

  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'clears the sent text from the origin view when a %s send finishes after a view switch',
    async (protocol) => {
      let finishSend: () => void = () => {};
      const props = {
        protocol,
        isConnected: true,
        allowOutbox: false,
        onSendChunk: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              finishSend = resolve;
            }),
        ),
      };
      const user = userEvent.setup();
      const { rerender } = render(<ChatComposer {...props} viewKey="ch:1" />);
      await user.type(screen.getByRole('textbox'), 'hello mesh');
      await user.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => {
        expect(props.onSendChunk).toHaveBeenCalled();
      });

      rerender(<ChatComposer {...props} viewKey="ch:2" />);
      await act(async () => {
        finishSend();
        await Promise.resolve();
      });

      expect(loadDraftsInitial(protocol)['ch:1']).toBeUndefined();
      expect(screen.getByRole('textbox')).toHaveValue('');
    },
  );

  it('clears the sent text when an intercepted send finishes after the composer unmounts', async () => {
    let finishIntercept: (handled: boolean) => void = () => {};
    const props = {
      protocol: 'reticulum' as const,
      viewKey: 'rrc:hub:#general',
      isConnected: true,
      allowOutbox: false,
      onSendChunk: vi.fn(),
      onInterceptSend: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finishIntercept = resolve;
          }),
      ),
    };
    const user = userEvent.setup();
    const { unmount } = render(<ChatComposer {...props} />);
    await user.type(screen.getByRole('textbox'), '/msg peer hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    // Compact layout: Back to list unmounts the composer while the send is in flight.
    unmount();
    expect(loadDraftsInitial('reticulum')['rrc:hub:#general']).toBe('/msg peer hello');
    await act(async () => {
      finishIntercept(true);
      await Promise.resolve();
    });

    expect(loadDraftsInitial('reticulum')['rrc:hub:#general']).toBeUndefined();
    render(<ChatComposer {...props} />);
    expect(screen.getByRole('textbox')).toHaveValue('');
  });

  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'clears the sent text when a %s send finishes after the composer unmounts',
    async (protocol) => {
      let finishSend: () => void = () => {};
      const props = {
        protocol,
        viewKey: 'ch:1',
        isConnected: true,
        allowOutbox: false,
        onSendChunk: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              finishSend = resolve;
            }),
        ),
      };
      const user = userEvent.setup();
      const { unmount } = render(<ChatComposer {...props} />);
      await user.type(screen.getByRole('textbox'), 'hello mesh');
      await user.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => {
        expect(props.onSendChunk).toHaveBeenCalled();
      });

      unmount();
      expect(loadDraftsInitial(protocol)['ch:1']).toBe('hello mesh');
      await act(async () => {
        finishSend();
        await Promise.resolve();
      });

      expect(loadDraftsInitial(protocol)['ch:1']).toBeUndefined();
    },
  );

  it('shows the reason when an intercepted send fails after the composer unmounts', async () => {
    let failIntercept: (err: Error) => void = () => {};
    const props = {
      protocol: 'reticulum' as const,
      isConnected: true,
      allowOutbox: false,
      onSendChunk: vi.fn(),
      onInterceptSend: vi.fn(
        () =>
          new Promise<boolean>((_resolve, reject) => {
            failIntercept = reject;
          }),
      ),
    };
    const user = userEvent.setup();
    const { unmount } = render(<ChatComposer {...props} viewKey="rrc:hub:#late-fail" />);
    await user.type(screen.getByRole('textbox'), '/msg peer hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    // Compact layout: Back to list unmounts the composer while the send is in flight.
    unmount();
    await act(async () => {
      failIntercept(new Error('peer unreachable'));
      await Promise.resolve();
    });

    const { rerender } = render(<ChatComposer {...props} viewKey="rrc:hub:#late-fail" />);
    expect(screen.getByRole('alert')).toHaveTextContent('peer unreachable');
    expect(screen.getByRole('textbox')).toHaveValue('/msg peer hello');

    // Shown once: leaving the view and coming back clears it.
    rerender(<ChatComposer {...props} viewKey="rrc:hub:#ops" />);
    rerender(<ChatComposer {...props} viewKey="rrc:hub:#late-fail" />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'shows the reason when a %s send fails after the composer unmounts',
    async (protocol) => {
      let failSend: (err: Error) => void = () => {};
      const props = {
        protocol,
        isConnected: true,
        allowOutbox: false,
        onSendChunk: vi.fn(
          () =>
            new Promise<void>((_resolve, reject) => {
              failSend = reject;
            }),
        ),
      };
      const user = userEvent.setup();
      const { unmount } = render(<ChatComposer {...props} viewKey="ch:5" />);
      await user.type(screen.getByRole('textbox'), 'hello mesh');
      await user.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => {
        expect(props.onSendChunk).toHaveBeenCalled();
      });

      unmount();
      await act(async () => {
        failSend(new Error('radio busy'));
        await Promise.resolve();
      });

      // A composer on another view does not show it; the view the send came from does.
      const { rerender } = render(<ChatComposer {...props} viewKey="ch:6" />);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      rerender(<ChatComposer {...props} viewKey="ch:5" />);
      expect(screen.getByRole('alert')).toHaveTextContent('Send failed');
      expect(screen.getByRole('textbox')).toHaveValue('hello mesh');
    },
  );

  it('shows the reason in a composer already open on the view when the send fails', async () => {
    let failIntercept: (err: Error) => void = () => {};
    const props = {
      protocol: 'reticulum' as const,
      isConnected: true,
      allowOutbox: false,
      onSendChunk: vi.fn(),
      onInterceptSend: vi.fn(
        () =>
          new Promise<boolean>((_resolve, reject) => {
            failIntercept = reject;
          }),
      ),
    };
    const user = userEvent.setup();
    const { unmount } = render(<ChatComposer {...props} viewKey="rrc:hub:#reopened" />);
    await user.type(screen.getByRole('textbox'), '/msg peer hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    // Back to list, then the room is opened again before the send gives up.
    unmount();
    render(<ChatComposer {...props} viewKey="rrc:hub:#reopened" />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await act(async () => {
      failIntercept(new Error('peer unreachable'));
      await Promise.resolve();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('peer unreachable');
  });

  it('keeps the reason of a send that failed in another view while the user types there', async () => {
    let failIntercept: (err: Error) => void = () => {};
    const props = {
      protocol: 'reticulum' as const,
      isConnected: true,
      allowOutbox: false,
      onSendChunk: vi.fn(),
      onInterceptSend: vi.fn(
        () =>
          new Promise<boolean>((_resolve, reject) => {
            failIntercept = reject;
          }),
      ),
    };
    const user = userEvent.setup();
    const { rerender } = render(<ChatComposer {...props} viewKey="rrc:hub:#typed-away" />);
    await user.type(screen.getByRole('textbox'), '/msg peer hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    rerender(<ChatComposer {...props} viewKey="rrc:hub:#ops" />);
    await act(async () => {
      failIntercept(new Error('peer unreachable'));
      await Promise.resolve();
    });
    await user.type(screen.getByRole('textbox'), 'meanwhile');

    rerender(<ChatComposer {...props} viewKey="rrc:hub:#typed-away" />);
    expect(screen.getByRole('alert')).toHaveTextContent('peer unreachable');
    expect(screen.getByRole('textbox')).toHaveValue('/msg peer hello');
  });

  it('keeps the reason of a send that failed in another view while the user sends there', async () => {
    const failures: ((err: Error) => void)[] = [];
    const props = {
      protocol: 'reticulum' as const,
      isConnected: true,
      allowOutbox: false,
      onSendChunk: vi.fn(),
      onInterceptSend: vi.fn(
        () =>
          new Promise<boolean>((_resolve, reject) => {
            failures.push(reject);
          }),
      ),
    };
    const user = userEvent.setup();
    const { rerender } = render(<ChatComposer {...props} viewKey="rrc:hub:#sent-away" />);
    await user.type(screen.getByRole('textbox'), '/msg peer hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    rerender(<ChatComposer {...props} viewKey="rrc:hub:#ops" />);
    await act(async () => {
      failures[0](new Error('peer unreachable'));
      await Promise.resolve();
    });
    // A second send from the other view clears that view's error as it starts.
    await user.type(screen.getByRole('textbox'), '/me waves');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(failures).toHaveLength(2);

    rerender(<ChatComposer {...props} viewKey="rrc:hub:#sent-away" />);
    expect(screen.getByRole('alert')).toHaveTextContent('peer unreachable');
  });

  it('clears the sent text in a composer reopened on the view before the send finishes', async () => {
    let finishIntercept: (handled: boolean) => void = () => {};
    const props = {
      protocol: 'reticulum' as const,
      viewKey: 'rrc:hub:#reopened-ok',
      isConnected: true,
      allowOutbox: false,
      onSendChunk: vi.fn(),
      onInterceptSend: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finishIntercept = resolve;
          }),
      ),
    };
    const user = userEvent.setup();
    const { unmount } = render(<ChatComposer {...props} />);
    await user.type(screen.getByRole('textbox'), '/me waves');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    // Back to list, then the room is opened again while the send is still in flight.
    unmount();
    render(<ChatComposer {...props} />);
    expect(screen.getByRole('textbox')).toHaveValue('/me waves');

    await act(async () => {
      finishIntercept(true);
      await Promise.resolve();
    });
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(loadDraftsInitial('reticulum')['rrc:hub:#reopened-ok']).toBeUndefined();
  });

  it('keeps an edit made in the reopened composer when the earlier send finishes', async () => {
    let finishIntercept: (handled: boolean) => void = () => {};
    const props = {
      protocol: 'reticulum' as const,
      viewKey: 'rrc:hub:#reopened-edit',
      isConnected: true,
      allowOutbox: false,
      onSendChunk: vi.fn(),
      onInterceptSend: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finishIntercept = resolve;
          }),
      ),
    };
    const user = userEvent.setup();
    const { unmount } = render(<ChatComposer {...props} />);
    await user.type(screen.getByRole('textbox'), '/me waves');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    unmount();
    render(<ChatComposer {...props} />);
    await user.type(screen.getByRole('textbox'), ' again');

    await act(async () => {
      finishIntercept(true);
      await Promise.resolve();
    });
    expect(screen.getByRole('textbox')).toHaveValue('/me waves again');
  });

  it('keeps a newer origin draft when a send finishes after a view switch', async () => {
    let finishIntercept: (handled: boolean) => void = () => {};
    const props = {
      protocol: 'reticulum' as const,
      isConnected: true,
      allowOutbox: false,
      onSendChunk: vi.fn(),
      onInterceptSend: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finishIntercept = resolve;
          }),
      ),
    };
    const user = userEvent.setup();
    const { rerender } = render(<ChatComposer {...props} viewKey="rrc:hub:#general" />);
    await user.type(screen.getByRole('textbox'), '/msg peer hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    rerender(<ChatComposer {...props} viewKey="rrc:hub:@peer" />);
    saveDraft('reticulum', 'rrc:hub:#general', 'newer room draft');
    await act(async () => {
      finishIntercept(true);
      await Promise.resolve();
    });

    expect(loadDraftsInitial('reticulum')['rrc:hub:#general']).toBe('newer room draft');
  });

  it('shows the reason on return when an intercepted send fails after a view switch', async () => {
    let failIntercept: (err: Error) => void = () => {};
    const props = {
      protocol: 'reticulum' as const,
      isConnected: true,
      allowOutbox: false,
      onSendChunk: vi.fn(),
      onInterceptSend: vi.fn(
        () =>
          new Promise<boolean>((_resolve, reject) => {
            failIntercept = reject;
          }),
      ),
    };
    const user = userEvent.setup();
    const { rerender } = render(<ChatComposer {...props} viewKey="rrc:hub:#general" />);
    await user.type(screen.getByRole('textbox'), '/msg peer hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    rerender(<ChatComposer {...props} viewKey="rrc:hub:#ops" />);
    await act(async () => {
      failIntercept(new Error('peer unreachable'));
      await Promise.resolve();
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    rerender(<ChatComposer {...props} viewKey="rrc:hub:@other" />);
    rerender(<ChatComposer {...props} viewKey="rrc:hub:#general" />);
    expect(screen.getByRole('alert')).toHaveTextContent('peer unreachable');
    expect(screen.getByRole('textbox')).toHaveValue('/msg peer hello');

    // Shown once: leaving the room again clears it.
    rerender(<ChatComposer {...props} viewKey="rrc:hub:#ops" />);
    rerender(<ChatComposer {...props} viewKey="rrc:hub:#general" />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'shows the reason on return when a %s send fails after a view switch',
    async (protocol) => {
      let failSend: (err: Error) => void = () => {};
      const props = {
        protocol,
        isConnected: true,
        allowOutbox: false,
        onSendChunk: vi.fn(
          () =>
            new Promise<void>((_resolve, reject) => {
              failSend = reject;
            }),
        ),
      };
      const user = userEvent.setup();
      const { rerender } = render(<ChatComposer {...props} viewKey="ch:1" />);
      await user.type(screen.getByRole('textbox'), 'hello mesh');
      await user.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => {
        expect(props.onSendChunk).toHaveBeenCalled();
      });

      rerender(<ChatComposer {...props} viewKey="ch:2" />);
      await act(async () => {
        failSend(new Error('radio busy'));
        await Promise.resolve();
      });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      rerender(<ChatComposer {...props} viewKey="ch:1" />);
      expect(screen.getByRole('alert')).toHaveTextContent('Send failed');
      expect(screen.getByRole('textbox')).toHaveValue('hello mesh');
    },
  );

  it('clears a send error the user already saw once they leave the view', async () => {
    const props = {
      protocol: 'reticulum' as const,
      isConnected: true,
      allowOutbox: false,
      onSendChunk: vi.fn(),
      onInterceptSend: vi.fn(() => Promise.reject(new Error('peer unreachable'))),
    };
    const user = userEvent.setup();
    const { rerender } = render(<ChatComposer {...props} viewKey="rrc:hub:#general" />);
    await user.type(screen.getByRole('textbox'), '/msg peer hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('peer unreachable');

    rerender(<ChatComposer {...props} viewKey="rrc:hub:#ops" />);
    rerender(<ChatComposer {...props} viewKey="rrc:hub:#general" />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('/msg peer hello');
  });

  it('shows emoji-picker on Linux when emoji button is clicked', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Emoji' }));
    expect(document.querySelector('emoji-picker')).toBeInTheDocument();
  });

  it('inserts emoji from Linux picker into textarea', async () => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Emoji' }));
    const picker = document.querySelector('emoji-picker');
    expect(picker).toBeInTheDocument();
    fireEvent(
      picker!,
      new CustomEvent('emoji-click', {
        detail: { emoji: { unicode: '😀' } },
        bubbles: true,
      }),
    );
    expect(screen.getByRole('textbox')).toHaveValue('😀');
  });

  // Keyboard and assistive-tech activation fire click with no mousedown first.
  describe.each(['darwin', 'win32'] as const)(
    'Emoji pressed from the keyboard on %s',
    (platform) => {
      it.each([
        ['{Enter}', 'meshtastic'],
        ['{Enter}', 'meshcore'],
        ['{Enter}', 'reticulum'],
        ['[Space]', 'meshtastic'],
        ['[Space]', 'meshcore'],
        ['[Space]', 'reticulum'],
      ] as const)(
        'focuses the composer before the OS panel opens (%s, %s)',
        async (key, protocol) => {
          vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
          let focusedWhenPanelOpened: Element | null = null;
          vi.mocked(window.electronAPI.showEmojiPanel)
            .mockClear()
            .mockImplementation(() => {
              focusedWhenPanelOpened = document.activeElement;
              return Promise.resolve();
            });
          const user = userEvent.setup();
          render(
            <ChatComposer
              protocol={protocol}
              viewKey="ch:0"
              isConnected
              allowOutbox={false}
              onSendChunk={vi.fn()}
            />,
          );
          screen.getByRole('button', { name: 'Emoji' }).focus();
          await user.keyboard(key);
          expect(window.electronAPI.showEmojiPanel).toHaveBeenCalledOnce();
          expect(focusedWhenPanelOpened).toBe(screen.getByRole('textbox'));
        },
      );
    },
  );

  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'opens the inline emoji-picker when Emoji is pressed with Enter on Linux (%s)',
    async (protocol) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
      vi.mocked(window.electronAPI.showEmojiPanel).mockClear();
      const user = userEvent.setup();
      render(
        <ChatComposer
          protocol={protocol}
          viewKey="ch:0"
          isConnected
          allowOutbox={false}
          onSendChunk={vi.fn()}
        />,
      );
      screen.getByRole('button', { name: 'Emoji' }).focus();
      await user.keyboard('{Enter}');
      expect(document.querySelector('emoji-picker')).toBeInTheDocument();
      expect(window.electronAPI.showEmojiPanel).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['meshtastic', 'channel', '0 / 228'],
    ['meshtastic', 'dm', '0 / 228'],
    ['meshcore', 'channel', '0 / 158'],
    ['meshcore', 'dm', '0 / 160'],
    ['meshcore', 'room', '0 / 156'],
    ['meshcom', 'channel', '0 / 160'],
  ] as const)(
    'shows the %s %s counter in an empty box, in no live region',
    (protocol, ctx, text) => {
      render(
        <ChatComposer
          protocol={protocol}
          composerContext={ctx}
          viewKey="ch:0"
          isConnected
          allowOutbox={false}
          onSendChunk={vi.fn()}
        />,
      );
      const counter = screen.getByText(text);
      expect(counter.className).toContain('text-muted');
      // A screen reader would read every key press out loud.
      expect(counter.closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello' } });
      expect(counter).toHaveTextContent(text.replace('0', '5'));
    },
  );

  it('keeps the room for a full counter, so the row does not move while typing', () => {
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn()}
      />,
    );
    expect(screen.getByText('0 / 158').style.minWidth).toBe('8ch');
    // The info icon holds its place, but nobody can reach it before the limit is near.
    expect(screen.getByLabelText(SINGLE_PACKET_HINT).closest('.invisible')).not.toBeNull();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(140) } });
    expect(screen.getByText('140 / 158').style.minWidth).toBe('8ch');
    expect(screen.getByLabelText(SINGLE_PACKET_HINT).closest('.invisible')).toBeNull();
  });

  it('announces a split text again only when the number of parts changes, and a text that is too long', () => {
    const { container } = render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn()}
      />,
    );
    const announcedAt = (chars: number) => {
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(chars) } });
      return container.querySelector('[aria-live="polite"][aria-atomic="true"]')?.textContent;
    };
    const twoParts = announcedAt(300);
    expect(twoParts).toBeTruthy();
    expect(announcedAt(301)).toBe(twoParts);
    expect(announcedAt(500)).not.toBe(twoParts);
    expect(announcedAt(5000)).toMatch(/^Too long/);
  });

  it('shows no counter for a large LXMF limit until it is near', () => {
    render(
      <ChatComposer
        protocol="reticulum"
        viewKey="dm:2"
        isConnected
        isDmMode
        allowOutbox={false}
        onSendChunk={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(3000) } });
    expect(screen.queryByText('3000 / 4096')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(4000) } });
    expect(screen.getByText('4000 / 4096')).toBeInTheDocument();
  });

  it('shows approaching counter at 80%+ for meshtastic', () => {
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn()}
      />,
    );
    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, { target: { value: 'a'.repeat(183) } });
    expect(screen.getByText(`183 / ${MESHTASTIC_PAYLOAD_LIMIT}`)).toBeInTheDocument();
  });

  it('shows the limit that is left for typed text while replying', () => {
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        senderDisplayName="Example Node"
        replyTo={{
          sender_id: 2,
          sender_name: 'Example Other Node 1',
          payload: 'parent',
          channel: 0,
          timestamp: 1780235760,
        }}
        onSendChunk={vi.fn()}
      />,
    );
    const textarea = screen.getByRole('textbox');
    expect(textarea).toHaveAttribute('maxlength', '122');
    expect(textarea).toHaveAccessibleDescription('Up to 122 characters. Single packet.');
    fireEvent.change(textarea, { target: { value: 'a'.repeat(122) } });
    expect(screen.getByText('122 / 122').className).toContain('text-orange-400');
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
  });

  it('tells a screen reader the limit of a reply that can be split', () => {
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        replyTo={{
          sender_id: 2,
          sender_name: 'Example Other Node 1',
          payload: 'parent',
          channel: 0,
          timestamp: 1780235760,
          packetId: 7,
        }}
        onSendChunk={vi.fn()}
      />,
    );
    expect(screen.getByRole('textbox')).toHaveAccessibleDescription(
      'Up to 223 characters per message.',
    );
    expect(screen.getByText('0 / 223')).toBeInTheDocument();
  });

  it('counts umlauts and emoji by their bytes, so a full message shows N / N', () => {
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="dm:2"
        isConnected
        isDmMode
        composerContext="dm"
        allowOutbox={false}
        onSendChunk={vi.fn()}
      />,
    );
    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, { target: { value: 'ü'.repeat(78) + '😀' } });
    expect(screen.getByText('160 / 160').className).toContain('text-orange-400');
  });

  it('counts characters where the split text says "characters"', () => {
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ü'.repeat(120) } });
    expect(screen.getAllByText('120 characters · 2 messages').length).toBeGreaterThanOrEqual(1);
  });

  it('shows split counter and send parts label when message exceeds limit', () => {
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn()}
      />,
    );
    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, { target: { value: 'a'.repeat(250) } });
    expect(screen.getAllByText('250 characters · 2 messages').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('button', { name: 'Send 2 parts' })).toBeInTheDocument();
  });

  it('paces meshtastic multi-chunk sends to avoid firmware RATE_LIMIT_EXCEEDED', async () => {
    // Regression: firmware rejects a second TEXT_MESSAGE_APP within 2s of the first
    // (Routing_Error.RATE_LIMIT_EXCEEDED). Chunks must not fire back-to-back.
    vi.useFakeTimers();
    try {
      const onSendChunk = vi.fn().mockResolvedValue(undefined);
      render(
        <ChatComposer
          protocol="meshtastic"
          viewKey="ch:0"
          isConnected
          allowOutbox={false}
          onSendChunk={onSendChunk}
        />,
      );
      const textarea = screen.getByRole('textbox');
      fireEvent.change(textarea, { target: { value: 'a'.repeat(250) } });
      fireEvent.click(screen.getByRole('button', { name: 'Send 2 parts' }));

      await vi.advanceTimersByTimeAsync(0);
      expect(onSendChunk).toHaveBeenCalledTimes(1);
      expect(onSendChunk).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining('[1/2]'),
        expect.objectContaining({ chunkIndex: 0 }),
      );

      await vi.advanceTimersByTimeAsync(MESHTASTIC_TEXT_CHUNK_SEND_INTERVAL_MS - 100);
      expect(onSendChunk).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(200);
      expect(onSendChunk).toHaveBeenCalledTimes(2);
      expect(onSendChunk).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('[2/2]'),
        expect.objectContaining({ chunkIndex: 1 }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not delay single-chunk meshtastic sends', async () => {
    vi.useFakeTimers();
    try {
      const onSendChunk = vi.fn().mockResolvedValue(undefined);
      render(
        <ChatComposer
          protocol="meshtastic"
          viewKey="ch:0"
          isConnected
          allowOutbox={false}
          onSendChunk={onSendChunk}
        />,
      );
      const textarea = screen.getByRole('textbox');
      fireEvent.change(textarea, { target: { value: 'hello' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));

      await vi.advanceTimersByTimeAsync(0);
      expect(onSendChunk).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a single-chunk meshcore message once', async () => {
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
      />,
    );
    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledTimes(1);
    });
    expect(onSendChunk).toHaveBeenCalledWith('hello', expect.objectContaining({ chunkIndex: 0 }));
    // No single-packet callout for an in-limit message.
    expect(screen.queryByText('Message too long for MeshCore')).toBeNull();
  });

  it('rightfully fails to send an over-length meshcore message (no split, blocked)', async () => {
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
      />,
    );
    const textarea = screen.getByRole('textbox');
    // MeshCore channel payload limit is ~130-158 bytes; 200 chars is over one packet.
    const longText = 'a'.repeat(200);
    fireEvent.change(textarea, { target: { value: longText } });

    // The single-packet callout explains why longer text is blocked.
    const note = await screen.findByRole('note');
    expect(note).toHaveTextContent('Message too long for MeshCore');

    // Send is disabled...
    const sendButton = screen.getByRole('button', { name: 'Send' });
    expect(sendButton).toBeDisabled();

    // ...and attempting to send via Enter is a no-op (handleSend guard), never split.
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await Promise.resolve();
    expect(onSendChunk).not.toHaveBeenCalled();

    // Draft is retained so the user can shorten and resend.
    expect((textarea as HTMLTextAreaElement).value).toBe(longText);
  });

  it('exposes a warn-phase hint about single-packet sends', () => {
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    const textarea = screen.getByRole('textbox');
    // ~85% of a ~157-char channel limit → warn phase (not over), surfacing the ⓘ hint.
    fireEvent.change(textarea, { target: { value: 'a'.repeat(140) } });
    expect(
      screen.getByLabelText(
        'MeshCore sends one packet per message; longer messages can’t be sent.',
      ),
    ).toBeInTheDocument();
  });

  it('shows a non-blocking fast-send warning when two meshcore sends happen within 5s', async () => {
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
      />,
    );
    const textarea = screen.getByRole('textbox');

    fireEvent.change(textarea, { target: { value: 'first' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledTimes(1);
    });
    // First send: not too fast, no warning.
    expect(screen.queryByRole('status')).toBeNull();

    fireEvent.change(textarea, { target: { value: 'second' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledTimes(2);
    });
    // Second send within 5s: both sends went through (never blocked) and the advisory shows.
    const warning = await screen.findByRole('status');
    expect(warning).toHaveTextContent('sending faster than the mesh');
  });

  it('does not show the fast-send warning for meshtastic (meshcore-only advisory)', async () => {
    vi.useFakeTimers();
    try {
      const onSendChunk = vi.fn().mockResolvedValue(undefined);
      render(
        <ChatComposer
          protocol="meshtastic"
          viewKey="ch:0"
          isConnected
          allowOutbox={false}
          onSendChunk={onSendChunk}
        />,
      );
      const textarea = screen.getByRole('textbox');
      fireEvent.change(textarea, { target: { value: 'first' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await vi.advanceTimersByTimeAsync(0);
      fireEvent.change(textarea, { target: { value: 'second' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      // Meshtastic send pacing delays the second send by the pacing interval; advance past it.
      await vi.advanceTimersByTimeAsync(MESHTASTIC_TEXT_CHUNK_SEND_INTERVAL_MS + 100);
      expect(onSendChunk).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('status')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('carries the fast-send advisory from a GIF send to a following text send', async () => {
    // A GIF is a live MeshCore packet, so a text send within 5s of it should still warn.
    localStorage.setItem(
      'mesh-client:appSettings',
      JSON.stringify({ meshcoreOpenWireCompatEnabled: true }),
    );
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Insert Giphy GIF' }));
    const gifField = screen.getByRole('textbox', { name: 'Giphy URL or id' });
    fireEvent.change(gifField, { target: { value: 'g:a5viI92PAF89q' } });
    await user.click(screen.getByRole('button', { name: 'Send GIF' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledWith('g:a5viI92PAF89q');
    });
    // First send of the session — no advisory yet.
    expect(screen.queryByRole('status')).toBeNull();

    const textarea = screen.getByRole('textbox', { name: 'Type a message…' });
    await user.type(textarea, 'quick follow-up');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledWith(
        'quick follow-up',
        expect.objectContaining({ chunkIndex: 0 }),
      );
    });
    const warning = await screen.findByRole('status');
    expect(warning).toHaveTextContent('sending faster than the mesh');
  });

  it('shows the fast-send advisory on rapid GIF-to-GIF sends', async () => {
    localStorage.setItem(
      'mesh-client:appSettings',
      JSON.stringify({ meshcoreOpenWireCompatEnabled: true }),
    );
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Insert Giphy GIF' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Giphy URL or id' }), {
      target: { value: 'g:a5viI92PAF89q' },
    });
    await user.click(screen.getByRole('button', { name: 'Send GIF' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('status')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Insert Giphy GIF' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Giphy URL or id' }), {
      target: { value: 'g:b6wjJ03QBG90r' },
    });
    await user.click(screen.getByRole('button', { name: 'Send GIF' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledTimes(2);
    });
    const warning = await screen.findByRole('status');
    expect(warning).toHaveTextContent('sending faster than the mesh');
  });

  it('carries the fast-send advisory from a shared location to a following text send', async () => {
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    const resolveShareLocation = vi.fn().mockResolvedValue({ lat: 39.7392, lon: -104.9903 });
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
        resolveShareLocation={resolveShareLocation}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Share location' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('status')).toBeNull();

    const textarea = screen.getByRole('textbox', { name: 'Type a message…' });
    await user.type(textarea, 'on my way');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledTimes(2);
    });
    const warning = await screen.findByRole('status');
    expect(warning).toHaveTextContent('sending faster than the mesh');
  });

  it('shows the fast-send advisory on rapid location-to-location sends', async () => {
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    const resolveShareLocation = vi.fn().mockResolvedValue({ lat: 39.7392, lon: -104.9903 });
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
        resolveShareLocation={resolveShareLocation}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Share location' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('status')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Share location' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledTimes(2);
    });
    const warning = await screen.findByRole('status');
    expect(warning).toHaveTextContent('sending faster than the mesh');
  });

  it('hides GIF button when MeshCore Open wire compat is disabled', () => {
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Insert Giphy GIF' })).toBeNull();
  });

  it('sends g: wire from GIF modal when Open wire compat is enabled', async () => {
    localStorage.setItem(
      'mesh-client:appSettings',
      JSON.stringify({ meshcoreOpenWireCompatEnabled: true }),
    );
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Insert Giphy GIF' }));
    const gifField = screen.getByRole('textbox', { name: 'Giphy URL or id' });
    fireEvent.change(gifField, { target: { value: 'g:a5viI92PAF89q' } });
    await user.click(screen.getByRole('button', { name: 'Send GIF' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledWith('g:a5viI92PAF89q');
    });
  });

  it('hides flood-scope menu button when showFloodScopeOverride is false', () => {
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole('button', { name: 'Change flood scope for this channel' }),
    ).toBeNull();
  });

  it('shows a compact flood-scope menu button until an override is selected', () => {
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        showFloodScopeOverride
        onSendChunk={vi.fn()}
      />,
    );
    const button = screen.getByRole('button', {
      name: 'Change flood scope for this channel',
    });
    expect(button).toBeInTheDocument();
    expect(button).toHaveTextContent('');
    expect(button).toHaveAttribute('title', 'Remembered per channel.');
  });

  it('sends with saved floodScopeOverride after selecting from menu', async () => {
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    const onRememberFloodScopePreset = vi.fn();
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        showFloodScopeOverride
        floodScopePresets={['#eu', '#jp']}
        onRememberFloodScopePreset={onRememberFloodScopePreset}
        onSendChunk={onSendChunk}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Change flood scope for this channel' }));
    // fireEvent: portaled menu is off-screen in jsdom (zero button rect).
    fireEvent.click(screen.getByRole('button', { name: '#eu' }));
    expect(
      screen.getByRole('button', {
        name: 'Change flood scope for this channel: #eu',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('#eu')).toBeInTheDocument();

    const textarea = screen.getByRole('textbox');
    await user.type(textarea, 'scoped hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledWith('scoped hello', {
        replyId: undefined,
        chunkIndex: 0,
        floodScopeOverride: '#eu',
      });
    });
    expect(onRememberFloodScopePreset).toHaveBeenCalledWith('#eu');
  });

  it('sends empty floodScopeOverride for Unscoped selection', async () => {
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    const onRememberFloodScopePreset = vi.fn();
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        showFloodScopeOverride
        floodScopePresets={['#eu']}
        onRememberFloodScopePreset={onRememberFloodScopePreset}
        onSendChunk={onSendChunk}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Change flood scope for this channel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unscoped' }));
    expect(
      screen.getByRole('button', {
        name: 'Change flood scope for this channel: Unscoped',
      }),
    ).toBeInTheDocument();

    const textarea = screen.getByRole('textbox');
    await user.type(textarea, 'unscoped hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledWith('unscoped hello', {
        replyId: undefined,
        chunkIndex: 0,
        floodScopeOverride: '',
      });
    });
    expect(onRememberFloodScopePreset).not.toHaveBeenCalled();
  });

  it('omits floodScopeOverride when Default scope is selected', async () => {
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        showFloodScopeOverride
        floodScopePresets={['#jp']}
        onSendChunk={onSendChunk}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Change flood scope for this channel' }));
    fireEvent.click(screen.getByRole('button', { name: '#jp' }));
    expect(
      screen.getByRole('button', {
        name: 'Change flood scope for this channel: #jp',
      }),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', {
        name: 'Change flood scope for this channel: #jp',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Default scope' }));
    expect(
      screen.getByRole('button', { name: 'Change flood scope for this channel' }),
    ).toBeInTheDocument();

    const textarea = screen.getByRole('textbox');
    await user.type(textarea, 'default hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledWith(
        'default hello',
        expect.objectContaining({
          replyId: undefined,
          chunkIndex: 0,
          floodScopeOverride: undefined,
        }),
      );
    });
  });

  it('remembers Unscoped on Public and #metro on metrolink across view switches', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        showFloodScopeOverride
        floodScopePresets={['#metro']}
        onSendChunk={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Change flood scope for this channel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unscoped' }));
    expect(
      screen.getByRole('button', {
        name: 'Change flood scope for this channel: Unscoped',
      }),
    ).toBeInTheDocument();
    expect(loadFloodScopeOverridesInitial('meshcore')['ch:0']).toBe(FLOOD_SCOPE_OVERRIDE_UNSCOPED);

    rerender(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:1"
        isConnected
        allowOutbox={false}
        showFloodScopeOverride
        floodScopePresets={['#metro']}
        onSendChunk={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Change flood scope for this channel' }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Change flood scope for this channel' }));
    fireEvent.click(screen.getByRole('button', { name: '#metro' }));
    expect(
      screen.getByRole('button', {
        name: 'Change flood scope for this channel: #metro',
      }),
    ).toBeInTheDocument();
    expect(loadFloodScopeOverridesInitial('meshcore')).toEqual({
      'ch:0': FLOOD_SCOPE_OVERRIDE_UNSCOPED,
      'ch:1': '#metro',
    });

    rerender(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        showFloodScopeOverride
        floodScopePresets={['#metro']}
        onSendChunk={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('button', {
        name: 'Change flood scope for this channel: Unscoped',
      }),
    ).toBeInTheDocument();

    rerender(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:1"
        isConnected
        allowOutbox={false}
        showFloodScopeOverride
        floodScopePresets={['#metro']}
        onSendChunk={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('button', {
        name: 'Change flood scope for this channel: #metro',
      }),
    ).toBeInTheDocument();
  });

  it('uses bound channel scope keys when radios switch or slots change without a view change', () => {
    const radioA = 'meshcore:pk:' + 'a'.repeat(64);
    const channel = { index: 1, name: 'Metro', secret: new Uint8Array(16).fill(12) };
    const keyA = meshcoreChannelScopeKey(radioA, channel)!;
    const keyB = meshcoreChannelScopeKey('meshcore:pk:' + 'b'.repeat(64), channel)!;
    const reusedKey = meshcoreChannelScopeKey(radioA, {
      ...channel,
      secret: new Uint8Array(16).fill(13),
    })!;
    saveFloodScopeOverride('meshcore', 'ch:1', '#legacy');
    saveFloodScopeOverride('meshcore', keyA, '#metro');
    const props = {
      protocol: 'meshcore' as const,
      viewKey: 'ch:1',
      isConnected: true,
      allowOutbox: false,
      showFloodScopeOverride: true,
      onSendChunk: vi.fn(),
    };
    const { rerender } = render(<ChatComposer {...props} floodScopeStorageKey={keyA} />);
    expect(
      screen.getByRole('button', { name: 'Change flood scope for this channel: #metro' }),
    ).toBeInTheDocument();
    for (const key of [keyB, reusedKey, null]) {
      rerender(<ChatComposer {...props} floodScopeStorageKey={key} />);
      expect(
        screen.getByRole('button', { name: 'Change flood scope for this channel' }),
      ).toBeInTheDocument();
    }
    rerender(<ChatComposer {...props} floodScopeStorageKey={keyA} />);
    act(() => {
      saveFloodScopeOverride('meshcore', keyA, FLOOD_SCOPE_OVERRIDE_UNSCOPED);
    });
    expect(
      screen.getByRole('button', { name: 'Change flood scope for this channel: Unscoped' }),
    ).toBeInTheDocument();
    rerender(<ChatComposer {...props} viewKey="ch:2" floodScopeStorageKey={keyB} />);
    expect(loadFloodScopeOverridesInitial('meshcore')[keyA]).toBe(FLOOD_SCOPE_OVERRIDE_UNSCOPED);
  });

  it('restores per-channel flood scope from localStorage on mount', () => {
    localStorage.setItem(
      floodScopeOverridesStorageKey('meshcore'),
      JSON.stringify({
        'ch:0': FLOOD_SCOPE_OVERRIDE_UNSCOPED,
        'ch:1': '#metro',
      }),
    );
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:1"
        isConnected
        allowOutbox={false}
        showFloodScopeOverride
        floodScopePresets={['#metro']}
        onSendChunk={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('button', {
        name: 'Change flood scope for this channel: #metro',
      }),
    ).toBeInTheDocument();
  });

  it('applies a custom scope from the menu and remembers it after successful send', async () => {
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    const onRememberFloodScopePreset = vi.fn();
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        showFloodScopeOverride
        floodScopePresets={[]}
        onRememberFloodScopePreset={onRememberFloodScopePreset}
        onSendChunk={onSendChunk}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Change flood scope for this channel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Custom scope…' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Custom flood scope hashtag' }), {
      target: { value: 'berlin' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Use scope' }));
    expect(
      screen.getByRole('button', {
        name: 'Change flood scope for this channel: #berlin',
      }),
    ).toBeInTheDocument();

    const textarea = screen.getByRole('textbox', { name: 'Type a message…' });
    await user.type(textarea, 'custom hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledWith('custom hello', {
        replyId: undefined,
        chunkIndex: 0,
        floodScopeOverride: '#berlin',
      });
    });
    expect(onRememberFloodScopePreset).toHaveBeenCalledWith('#berlin');
  });

  it('does not remember a custom scope when send fails', async () => {
    const onSendChunk = vi.fn().mockRejectedValue(new Error('timeout'));
    const onRememberFloodScopePreset = vi.fn();
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        showFloodScopeOverride
        floodScopePresets={[]}
        onRememberFloodScopePreset={onRememberFloodScopePreset}
        onSendChunk={onSendChunk}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Change flood scope for this channel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Custom scope…' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Custom flood scope hashtag' }), {
      target: { value: '#fail' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Use scope' }));

    const textarea = screen.getByRole('textbox', { name: 'Type a message…' });
    await user.type(textarea, 'will fail');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('timeout');
    });
    expect(onRememberFloodScopePreset).not.toHaveBeenCalled();
  });

  it('applies the per-channel flood scope override to GIF and location sends', async () => {
    localStorage.setItem(
      'mesh-client:appSettings',
      JSON.stringify({ meshcoreOpenWireCompatEnabled: true }),
    );
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    const resolveShareLocation = vi.fn().mockResolvedValue({ lat: 39.7392, lon: -104.9903 });
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        showFloodScopeOverride
        floodScopePresets={['#eu']}
        onSendChunk={onSendChunk}
        resolveShareLocation={resolveShareLocation}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Change flood scope for this channel' }));
    fireEvent.click(screen.getByRole('button', { name: '#eu' }));

    await user.click(screen.getByRole('button', { name: 'Insert Giphy GIF' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Giphy URL or id' }), {
      target: { value: 'g:a5viI92PAF89q' },
    });
    await user.click(screen.getByRole('button', { name: 'Send GIF' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledWith('g:a5viI92PAF89q', { floodScopeOverride: '#eu' });
    });

    await user.click(screen.getByRole('button', { name: 'Share location' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenLastCalledWith(expect.any(String), {
        floodScopeOverride: '#eu',
      });
    });
  });

  it.each([
    { link: 'closed', hasRadio: false, toasts: 0 },
    { link: 'still open', hasRadio: true, toasts: 1 },
  ])(
    'shows $toasts toasts for a shared map pin without an answer when the link is $link',
    async ({ hasRadio, toasts }) => {
      localStorage.setItem(
        'mesh-client:appSettings',
        JSON.stringify({ shareLocationSendWaypoint: true }),
      );
      registerMeshtasticSession({ hasRadio: () => hasRadio } as never);
      const unanswered = { id: 1, error: Mesh.Routing_Error.TIMEOUT };
      const onSendLocationWaypoint = vi.fn().mockRejectedValue(unanswered);
      const user = userEvent.setup();
      render(
        <ToastProvider>
          <ChatComposer
            protocol="meshtastic"
            viewKey="channel:0"
            isConnected
            onSendChunk={vi.fn().mockResolvedValue(undefined)}
            resolveShareLocation={vi.fn().mockResolvedValue({ lat: 39.7392, lon: -104.9903 })}
            onSendLocationWaypoint={onSendLocationWaypoint}
          />
        </ToastProvider>,
      );

      await user.click(screen.getByRole('button', { name: 'Share location' }));
      await waitFor(() => {
        expect(onSendLocationWaypoint).toHaveBeenCalledTimes(1);
      });
      await act(() => Promise.resolve());

      expect(screen.queryAllByText('chatPanel.shareLocationWaypointFailed')).toHaveLength(toasts);
      registerMeshtasticSession(null);
    },
  );

  it('queues an offline draft once and reports queue failures while keeping the draft', async () => {
    let resolveQueue: ((value: OutboxEntry) => void) | null = null;
    const queueOutbox = vi.fn(
      () =>
        new Promise<OutboxEntry>((resolve) => {
          resolveQueue = resolve;
        }),
    );
    const onSendChunk = vi.fn();
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="ch:0"
        isConnected={false}
        allowOutbox
        queueOutbox={queueOutbox as unknown as (entry: OutboxEntryInput) => Promise<OutboxEntry>}
        onSendChunk={onSendChunk}
      />,
    );
    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, { target: { value: 'offline hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    await waitFor(() => {
      expect(queueOutbox).toHaveBeenCalledTimes(1);
    });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await Promise.resolve();
    expect(queueOutbox).toHaveBeenCalledTimes(1);
    act(() => {
      resolveQueue?.({ id: 1 } as OutboxEntry);
    });
    await waitFor(() => {
      expect(queueOutbox).toHaveBeenCalledTimes(1);
    });
    expect(onSendChunk).not.toHaveBeenCalled();
  });

  it('shows a send error and keeps the draft when queueing the offline outbox fails', async () => {
    const queueOutbox = vi.fn().mockRejectedValue(new Error('db locked'));
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="ch:0"
        isConnected={false}
        allowOutbox
        queueOutbox={queueOutbox}
        onSendChunk={vi.fn()}
      />,
    );
    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, { target: { value: 'keep me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Send failed');
    expect(textarea).toHaveValue('keep me');
  });

  it('queues only unsent chunks when a live multi-chunk send fails partway', async () => {
    const onSendChunk = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('radio busy'));
    const queueOutbox = vi.fn().mockResolvedValue({ id: 1 });
    render(
      <ChatComposer
        protocol="reticulum"
        viewKey="rrc:hub:general"
        isConnected
        allowOutbox
        payloadLimit={50}
        shouldSuppressLimits={() => false}
        queueOutbox={queueOutbox}
        onSendChunk={onSendChunk}
        sendButtonLabel="Send"
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(60) } });
    fireEvent.click(screen.getByRole('button', { name: 'Send 2 parts' }));
    await waitFor(() => {
      expect(queueOutbox).toHaveBeenCalledTimes(1);
    });
    const sentChunks = onSendChunk.mock.calls.map((call) => call[0] as string);
    expect(sentChunks.length).toBeGreaterThanOrEqual(2);
    expect(queueOutbox.mock.calls[0]?.[0]).toMatchObject({ payload: sentChunks[1] });
  });

  it('rolls back acknowledged chunks when a scheduled multi-chunk send fails partway', async () => {
    const rows: OutboxEntry[] = [];
    let nextId = 1;
    let failed = false;
    const queueOutbox = vi.fn((entry: OutboxEntryInput) => {
      if (!failed && rows.length === 1) {
        failed = true;
        return Promise.reject(new Error('db locked'));
      }
      const row = outboxEntryFromInput(nextId++, entry);
      rows.push(row);
      return Promise.resolve(row);
    });
    const rescheduleOutbox = vi.fn().mockResolvedValue(true);
    const discardOutbox = vi.fn((id: number) => {
      const index = rows.findIndex((r) => r.id === id);
      if (index >= 0) rows.splice(index, 1);
      return Promise.resolve();
    });
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="reticulum"
        viewKey="rrc:hub:general"
        isConnected
        allowOutbox
        allowScheduledSend
        payloadLimit={50}
        shouldSuppressLimits={() => false}
        queueOutbox={queueOutbox}
        outboxRows={rows}
        rescheduleOutbox={rescheduleOutbox}
        discardOutbox={discardOutbox}
        onSendChunk={vi.fn()}
        sendButtonLabel="Send"
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(60) } });
    await user.click(screen.getByRole('button', { name: 'Send options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Send later' }));
    await screen.findByRole('heading', { name: 'Schedule message' });
    fireEvent.click(screen.getByRole('button', { name: 'In 15 minutes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => {
      expect(queueOutbox).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(discardOutbox).toHaveBeenCalledWith(1);
    });
    expect(rows).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => {
      expect(queueOutbox).toHaveBeenCalledTimes(4);
    });
    const payloads = queueOutbox.mock.calls.map(
      (call) => (call[0] as { payload: string } | undefined)?.payload,
    );
    expect(payloads[2]).toBe(payloads[0]);
    expect(payloads[3]).toBe(payloads[1]);
    expect(rescheduleOutbox).not.toHaveBeenCalled();
  });

  it('stages scheduled chunks as blocked and publishes only after all chunks are queued', async () => {
    const rows: OutboxEntry[] = [];
    let nextId = 1;
    const queueOutbox = vi.fn((entry: OutboxEntryInput) => {
      const row = outboxEntryFromInput(nextId++, entry);
      rows.push(row);
      return Promise.resolve(row);
    });
    const publishScheduledOutboxRows = vi.fn((ids: readonly number[], scheduledAt: number) => {
      for (const id of ids) {
        const row = rows.find((r) => r.id === id);
        if (row) {
          row.status = 'queued';
          row.error = null;
          row.nextRetryAt = scheduledAt;
        }
      }
      return Promise.resolve();
    });
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="reticulum"
        viewKey="rrc:hub:general"
        isConnected
        allowOutbox
        allowScheduledSend
        payloadLimit={50}
        shouldSuppressLimits={() => false}
        queueOutbox={queueOutbox}
        outboxRows={rows}
        discardOutbox={vi.fn()}
        publishScheduledOutboxRows={publishScheduledOutboxRows}
        onSendChunk={vi.fn()}
        sendButtonLabel="Send"
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(60) } });
    await user.click(screen.getByRole('button', { name: 'Send options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Send later' }));
    await screen.findByRole('heading', { name: 'Schedule message' });
    fireEvent.click(screen.getByRole('button', { name: 'In 15 minutes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => {
      expect(publishScheduledOutboxRows).toHaveBeenCalledWith([1, 2], expect.any(Number));
    });
    expect(queueOutbox.mock.calls.map((call) => call[0]?.status)).toEqual(['blocked', 'blocked']);
    expect(rows.map((row) => row.status)).toEqual(['queued', 'queued']);
  });

  it('revokes every rollback target before awaiting the first discard', async () => {
    const rows: OutboxEntry[] = [];
    let nextId = 1;
    const queueOutbox = vi.fn((entry: OutboxEntryInput) => {
      if (rows.length === 2) return Promise.reject(new Error('db locked'));
      const row = outboxEntryFromInput(nextId++, entry);
      rows.push(row);
      return Promise.resolve(row);
    });
    const revokeOutboxRows = vi.fn();
    const discardOutbox = vi.fn((id: number) => {
      rows.splice(
        rows.findIndex((r) => r.id === id),
        1,
      );
      return Promise.resolve();
    });
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="reticulum"
        viewKey="rrc:hub:general"
        isConnected
        allowOutbox
        allowScheduledSend
        payloadLimit={50}
        shouldSuppressLimits={() => false}
        queueOutbox={queueOutbox}
        outboxRows={rows}
        discardOutbox={discardOutbox}
        revokeOutboxRows={revokeOutboxRows}
        publishScheduledOutboxRows={vi.fn()}
        onSendChunk={vi.fn()}
        sendButtonLabel="Send"
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(120) } });
    await user.click(screen.getByRole('button', { name: 'Send options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Send later' }));
    await screen.findByRole('heading', { name: 'Schedule message' });
    fireEvent.click(screen.getByRole('button', { name: 'In 15 minutes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => {
      expect(discardOutbox).toHaveBeenCalledWith(2);
    });
    expect(revokeOutboxRows).toHaveBeenCalledWith([1, 2]);
    expect(revokeOutboxRows.mock.invocationCallOrder[0]).toBeLessThan(
      discardOutbox.mock.invocationCallOrder[0],
    );
  });

  it('re-queues the full draft at a new time after rolling back a failed schedule', async () => {
    const rows: OutboxEntry[] = [];
    let nextId = 1;
    let failed = false;
    const queueOutbox = vi.fn((entry: OutboxEntryInput) => {
      if (!failed && rows.length === 1) {
        failed = true;
        return Promise.reject(new Error('db locked'));
      }
      const row = outboxEntryFromInput(nextId++, entry);
      rows.push(row);
      return Promise.resolve(row);
    });
    const rescheduleOutbox = vi.fn().mockResolvedValue(true);
    const discardOutbox = vi.fn((id: number) => {
      const index = rows.findIndex((r) => r.id === id);
      if (index >= 0) rows.splice(index, 1);
      return Promise.resolve();
    });
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="reticulum"
        viewKey="rrc:hub:general"
        isConnected
        allowOutbox
        allowScheduledSend
        payloadLimit={50}
        shouldSuppressLimits={() => false}
        queueOutbox={queueOutbox}
        outboxRows={rows}
        rescheduleOutbox={rescheduleOutbox}
        discardOutbox={discardOutbox}
        onSendChunk={vi.fn()}
        sendButtonLabel="Send"
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(60) } });
    await user.click(screen.getByRole('button', { name: 'Send options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Send later' }));
    await screen.findByRole('heading', { name: 'Schedule message' });
    fireEvent.click(screen.getByRole('button', { name: 'In 15 minutes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => {
      expect(queueOutbox).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(discardOutbox).toHaveBeenCalledWith(1);
    });
    const firstTime = queueOutbox.mock.calls[0]?.[0]?.nextRetryAt;
    fireEvent.click(screen.getByRole('button', { name: 'In 1 hour' }));
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => {
      expect(queueOutbox).toHaveBeenCalledTimes(4);
    });
    const retryEntries = queueOutbox.mock.calls.slice(2).map((call) => call[0]);
    expect(retryEntries.every((entry) => entry?.nextRetryAt !== firstTime)).toBe(true);
    expect(rows.map((r) => r.nextRetryAt)).toEqual([
      retryEntries[0]?.nextRetryAt,
      retryEntries[1]?.nextRetryAt,
    ]);
    expect(rescheduleOutbox).not.toHaveBeenCalled();
  });

  it('re-queues the full draft when a persisted prefix row is gone before retry', async () => {
    const rows: OutboxEntry[] = [];
    let nextId = 1;
    let failed = false;
    const queueOutbox = vi.fn((entry: OutboxEntryInput) => {
      if (!failed && rows.length === 1) {
        failed = true;
        return Promise.reject(new Error('db locked'));
      }
      const row = outboxEntryFromInput(nextId++, entry);
      rows.push(row);
      return Promise.resolve(row);
    });
    const discardOutbox = vi.fn((id: number) => {
      const index = rows.findIndex((r) => r.id === id);
      if (index >= 0) rows.splice(index, 1);
      return Promise.resolve();
    });
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="reticulum"
        viewKey="rrc:hub:general"
        isConnected
        allowOutbox
        allowScheduledSend
        payloadLimit={50}
        shouldSuppressLimits={() => false}
        queueOutbox={queueOutbox}
        outboxRows={rows}
        discardOutbox={discardOutbox}
        onSendChunk={vi.fn()}
        sendButtonLabel="Send"
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(60) } });
    await user.click(screen.getByRole('button', { name: 'Send options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Send later' }));
    await screen.findByRole('heading', { name: 'Schedule message' });
    fireEvent.click(screen.getByRole('button', { name: 'In 15 minutes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => {
      expect(queueOutbox).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(discardOutbox).toHaveBeenCalledWith(1);
    });
    // Simulate the user cancelling the queued prefix row from the outbox list.
    rows.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => {
      expect(queueOutbox).toHaveBeenCalledTimes(4);
    });
    const payloads = queueOutbox.mock.calls.map(
      (call) => (call[0] as { payload: string } | undefined)?.payload,
    );
    expect(payloads[2]).toBe(payloads[0]);
    expect(payloads[3]).toBe(payloads[1]);
    expect(discardOutbox).toHaveBeenCalledTimes(1);
  });

  it('rolls back partial scheduled rows when cancelling the dialog', async () => {
    const rows: OutboxEntry[] = [];
    let failed = false;
    const queueOutbox = vi.fn((entry: OutboxEntryInput) => {
      if (!failed && rows.length === 1) {
        failed = true;
        return Promise.reject(new Error('db locked'));
      }
      const row = outboxEntryFromInput(rows.length + 1, entry);
      rows.push(row);
      return Promise.resolve(row);
    });
    const discardOutbox = vi.fn((id: number) => {
      const index = rows.findIndex((r) => r.id === id);
      if (index >= 0) rows.splice(index, 1);
      return Promise.resolve();
    });
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="reticulum"
        viewKey="rrc:hub:general"
        isConnected
        allowOutbox
        allowScheduledSend
        payloadLimit={50}
        shouldSuppressLimits={() => false}
        queueOutbox={queueOutbox}
        outboxRows={rows}
        discardOutbox={discardOutbox}
        onSendChunk={vi.fn()}
        sendButtonLabel="Send"
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(60) } });
    await user.click(screen.getByRole('button', { name: 'Send options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Send later' }));
    await screen.findByRole('heading', { name: 'Schedule message' });
    fireEvent.click(screen.getByRole('button', { name: 'In 15 minutes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => {
      expect(queueOutbox).toHaveBeenCalledTimes(2);
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(discardOutbox).toHaveBeenCalledWith(1);
    });
    expect(rows).toEqual([]);
  });

  it('reports failed cancellation cleanup and retries rollback on the next cancel', async () => {
    const rows: OutboxEntry[] = [];
    let failed = false;
    const queueOutbox = vi.fn((entry: OutboxEntryInput) => {
      if (!failed && rows.length === 1) {
        failed = true;
        return Promise.reject(new Error('db locked'));
      }
      const row = outboxEntryFromInput(rows.length + 1, entry);
      rows.push(row);
      return Promise.resolve(row);
    });
    const discardOutbox = vi
      .fn()
      .mockRejectedValueOnce(new Error('still locked'))
      .mockImplementation((id: number) => {
        const index = rows.findIndex((r) => r.id === id);
        if (index >= 0) rows.splice(index, 1);
        return Promise.resolve();
      });
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="reticulum"
        viewKey="rrc:hub:general"
        isConnected
        allowOutbox
        allowScheduledSend
        payloadLimit={50}
        shouldSuppressLimits={() => false}
        queueOutbox={queueOutbox}
        outboxRows={rows}
        discardOutbox={discardOutbox}
        onSendChunk={vi.fn()}
        sendButtonLabel="Send"
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(60) } });
    await user.click(screen.getByRole('button', { name: 'Send options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Send later' }));
    await screen.findByRole('heading', { name: 'Schedule message' });
    fireEvent.click(screen.getByRole('button', { name: 'In 15 minutes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => {
      expect(queueOutbox).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(discardOutbox).toHaveBeenCalledTimes(1);
    });
    // Progress is retained for the failed row, so closing the dialog retries cleanup.
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(discardOutbox).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not save the scheduled message. Try again.',
    );
    expect(rows).toEqual([]);
  });

  it('rolls back an abandoned partial schedule when the composer unmounts', async () => {
    const rows: OutboxEntry[] = [];
    let failed = false;
    const queueOutbox = vi.fn((entry: OutboxEntryInput) => {
      if (!failed && rows.length === 1) {
        failed = true;
        return Promise.reject(new Error('db locked'));
      }
      const row = outboxEntryFromInput(rows.length + 1, entry);
      rows.push(row);
      return Promise.resolve(row);
    });
    const discardOutbox = vi
      .fn()
      .mockRejectedValueOnce(new Error('still locked'))
      .mockImplementation((id: number) => {
        const index = rows.findIndex((r) => r.id === id);
        if (index >= 0) rows.splice(index, 1);
        return Promise.resolve();
      });
    const user = userEvent.setup();
    const { unmount } = render(
      <ChatComposer
        protocol="reticulum"
        viewKey="rrc:hub:general"
        isConnected
        allowOutbox
        allowScheduledSend
        payloadLimit={50}
        shouldSuppressLimits={() => false}
        queueOutbox={queueOutbox}
        outboxRows={rows}
        discardOutbox={discardOutbox}
        onSendChunk={vi.fn()}
        sendButtonLabel="Send"
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(60) } });
    await user.click(screen.getByRole('button', { name: 'Send options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Send later' }));
    await screen.findByRole('heading', { name: 'Schedule message' });
    fireEvent.click(screen.getByRole('button', { name: 'In 15 minutes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => {
      expect(discardOutbox).toHaveBeenCalledTimes(1);
    });
    unmount();
    await waitFor(() => {
      expect(discardOutbox).toHaveBeenCalledTimes(2);
    });
    expect(rows).toEqual([]);
  });

  it('waits for an in-flight enqueue before rolling back a cancelled schedule', async () => {
    const rows: OutboxEntry[] = [];
    let resolveSecond: ((row: OutboxEntry) => void) | undefined;
    let call = 0;
    const queueOutbox = vi.fn((entry: OutboxEntryInput) => {
      call += 1;
      if (call === 1) {
        const row = outboxEntryFromInput(1, entry);
        rows.push(row);
        return Promise.resolve(row);
      }
      return new Promise<OutboxEntry>((resolve) => {
        resolveSecond = resolve;
      });
    });
    const discardOutbox = vi.fn((id: number) => {
      const index = rows.findIndex((r) => r.id === id);
      if (index >= 0) rows.splice(index, 1);
      return Promise.resolve();
    });
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="reticulum"
        viewKey="rrc:hub:general"
        isConnected
        allowOutbox
        allowScheduledSend
        payloadLimit={50}
        shouldSuppressLimits={() => false}
        queueOutbox={queueOutbox}
        outboxRows={rows}
        discardOutbox={discardOutbox}
        onSendChunk={vi.fn()}
        sendButtonLabel="Send"
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(60) } });
    await user.click(screen.getByRole('button', { name: 'Send options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Send later' }));
    await screen.findByRole('heading', { name: 'Schedule message' });
    fireEvent.click(screen.getByRole('button', { name: 'In 15 minutes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => {
      expect(queueOutbox).toHaveBeenCalledTimes(2);
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(discardOutbox).not.toHaveBeenCalled();
    const secondEntry = queueOutbox.mock.calls[1]?.[0];
    if (!secondEntry) throw new Error('missing second entry');
    const secondRow = outboxEntryFromInput(2, secondEntry);
    rows.push(secondRow);
    resolveSecond?.(secondRow);
    await waitFor(() => {
      expect(discardOutbox.mock.calls.map((c) => c[0])).toEqual([1, 2]);
    });
    expect(rows).toEqual([]);
    expect(screen.getByRole('textbox')).toHaveValue('a'.repeat(60));
  });

  it('rejects scheduled prefix rows owned by another identity and restarts the full draft', async () => {
    const rows: OutboxEntry[] = [];
    let nextId = 1;
    let failed = false;
    let currentIdentity = 'id-a';
    const queueOutbox = vi.fn((entry: OutboxEntryInput) => {
      if (!failed && rows.length === 1) {
        failed = true;
        return Promise.reject(new Error('db locked'));
      }
      const row = { ...outboxEntryFromInput(nextId++, entry), identityId: currentIdentity };
      rows.push(row);
      return Promise.resolve(row);
    });
    const discardOutbox = vi.fn((id: number) => {
      const index = rows.findIndex((r) => r.id === id);
      if (index >= 0) rows.splice(index, 1);
      return Promise.resolve();
    });
    const user = userEvent.setup();
    const props = {
      protocol: 'reticulum' as const,
      viewKey: 'rrc:hub:general',
      isConnected: true,
      allowOutbox: true,
      allowScheduledSend: true,
      payloadLimit: 50,
      shouldSuppressLimits: () => false,
      queueOutbox,
      outboxRows: rows,
      discardOutbox,
      onSendChunk: vi.fn(),
      sendButtonLabel: 'Send',
    };
    const { rerender } = render(<ChatComposer {...props} identityId="id-a" />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a'.repeat(60) } });
    await user.click(screen.getByRole('button', { name: 'Send options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Send later' }));
    await screen.findByRole('heading', { name: 'Schedule message' });
    fireEvent.click(screen.getByRole('button', { name: 'In 15 minutes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => {
      expect(queueOutbox).toHaveBeenCalledTimes(2);
    });
    currentIdentity = 'id-b';
    rerender(<ChatComposer {...props} identityId="id-b" />);
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => {
      expect(queueOutbox).toHaveBeenCalledTimes(4);
    });
    expect(discardOutbox).toHaveBeenCalledWith(1);
    const payloads = queueOutbox.mock.calls.map(
      (call) => (call[0] as { payload: string } | undefined)?.payload,
    );
    expect(payloads[2]).toBe(payloads[0]);
    expect(payloads[3]).toBe(payloads[1]);
  });

  describe('VoiceMemoComposerButton', () => {
    beforeEach(() => {
      useReticulumVoiceMemoStore.getState().reset();
    });

    it('shows record button when compose is empty and onVoiceMemo is set', () => {
      render(
        <ChatComposer
          protocol="reticulum"
          viewKey="dm:1"
          isConnected
          allowOutbox={false}
          onSendChunk={vi.fn().mockResolvedValue(undefined)}
          onVoiceMemo={vi.fn()}
        />,
      );
      expect(screen.getByRole('button', { name: 'Record voice memo' })).toBeEnabled();
    });

    it('disables the button while starting', () => {
      useReticulumVoiceMemoStore.getState().setStarting();
      render(
        <ChatComposer
          protocol="reticulum"
          viewKey="dm:1"
          isConnected
          allowOutbox={false}
          onSendChunk={vi.fn().mockResolvedValue(undefined)}
          onVoiceMemo={vi.fn()}
        />,
      );
      expect(screen.getByRole('button', { name: 'Send voice memo' })).toBeDisabled();
    });

    it('includes elapsed seconds in aria-label while recording', () => {
      useReticulumVoiceMemoStore.getState().setStarting();
      useReticulumVoiceMemoStore.getState().startRecording('sess-1');
      useReticulumVoiceMemoStore.getState().tickElapsed(12);
      render(
        <ChatComposer
          protocol="reticulum"
          viewKey="dm:1"
          isConnected
          allowOutbox={false}
          onSendChunk={vi.fn().mockResolvedValue(undefined)}
          onVoiceMemo={vi.fn()}
        />,
      );
      expect(screen.getByRole('button', { name: 'Send voice memo (12s recorded)' })).toBeEnabled();
    });

    it('passes axe with voice memo button visible', async () => {
      const { container } = render(
        <ChatComposer
          protocol="reticulum"
          viewKey="dm:1"
          isConnected
          allowOutbox={false}
          onSendChunk={vi.fn().mockResolvedValue(undefined)}
          onVoiceMemo={vi.fn()}
        />,
      );
      hydrateAxeThemeColors(container);
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  describe('RRC hub body limits', () => {
    it('shows a wire-byte counter and splits sends under a hub payloadLimit', async () => {
      const onSendChunk = vi.fn().mockResolvedValue(undefined);
      const onInterceptSend = vi.fn().mockResolvedValue(false);
      render(
        <ChatComposer
          protocol="reticulum"
          viewKey="rrc:hub:general"
          isConnected
          allowOutbox={false}
          payloadLimit={50}
          shouldSuppressLimits={() => false}
          onInterceptSend={onInterceptSend}
          onSendChunk={onSendChunk}
          sendButtonLabel="Send"
        />,
      );
      const body = 'a'.repeat(60);
      fireEvent.change(screen.getByRole('textbox'), { target: { value: body } });
      expect(await screen.findByRole('button', { name: 'Send 2 parts' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Send 2 parts' }));
      await waitFor(() => {
        expect(onSendChunk.mock.calls.length).toBeGreaterThan(1);
      });
      expect(onInterceptSend).toHaveBeenCalled();
    });

    it('shows the hub limit at once, but not for a slash command that has none', () => {
      render(
        <ChatComposer
          protocol="reticulum"
          viewKey="rrc:hub:general"
          isConnected
          allowOutbox={false}
          payloadLimit={350}
          shouldSuppressLimits={(text) => text.startsWith('/')}
          onSendChunk={vi.fn()}
        />,
      );
      expect(screen.getByText('0 / 350')).toBeInTheDocument();
      fireEvent.change(screen.getByRole('textbox'), { target: { value: '/help' } });
      expect(screen.queryByText('5 / 350')).not.toBeInTheDocument();
    });

    it('intercepts slash commands without calling onSendChunk', async () => {
      const onSendChunk = vi.fn().mockResolvedValue(undefined);
      const onInterceptSend = vi.fn().mockResolvedValue(true);
      render(
        <ChatComposer
          protocol="reticulum"
          viewKey="rrc:hub:general"
          isConnected
          allowOutbox={false}
          payloadLimit={350}
          shouldSuppressLimits={() => true}
          onInterceptSend={onInterceptSend}
          onSendChunk={onSendChunk}
          sendButtonLabel="Send"
        />,
      );
      fireEvent.change(screen.getByRole('textbox'), { target: { value: '/help' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => {
        expect(onInterceptSend).toHaveBeenCalledWith('/help');
      });
      expect(onSendChunk).not.toHaveBeenCalled();
    });
  });

  it('shows a locale send-failed banner instead of raw Error.message', async () => {
    const onSendChunk = vi.fn().mockRejectedValue(new Error('radio busy'));
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Send failed');
    expect(alert).not.toHaveTextContent('radio busy');
  });

  it('maps Meshtastic not-connected throws to a locale banner', async () => {
    const onSendChunk = vi.fn().mockRejectedValue(new Error('Not connected'));
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="ch:0"
        isConnected
        allowOutbox={false}
        onSendChunk={onSendChunk}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Not connected — connect the radio and try again.');
  });

  it('keeps already-translated intercept errors (RRC preflight)', async () => {
    const onInterceptSend = vi
      .fn()
      .mockRejectedValue(new Error('Nickname is too long (limit 32 bytes).'));
    render(
      <ChatComposer
        protocol="reticulum"
        viewKey="rrc:hub:general"
        isConnected
        allowOutbox={false}
        onInterceptSend={onInterceptSend}
        onSendChunk={vi.fn()}
        sendButtonLabel="Send"
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '/nick toolongname' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Nickname is too long (limit 32 bytes).');
  });

  it.each(['meshtastic', 'reticulum'] as const)(
    'opens Schedule message from the Send later menu without sending immediately (%s)',
    async (protocol) => {
      const onSendChunk = vi.fn().mockResolvedValue(undefined);
      const queueOutbox = vi.fn().mockResolvedValue({ id: 'out-1' });
      const user = userEvent.setup();
      render(
        <ChatComposer
          protocol={protocol}
          viewKey="ch:0"
          isConnected
          allowOutbox
          allowScheduledSend
          queueOutbox={queueOutbox}
          onSendChunk={onSendChunk}
        />,
      );
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'later please' } });
      await user.click(screen.getByRole('button', { name: 'Send options' }));
      // fireEvent: portaled menu is off-screen in jsdom (zero button rect).
      fireEvent.click(screen.getByRole('menuitem', { name: 'Send later' }));
      expect(await screen.findByRole('heading', { name: 'Schedule message' })).toBeInTheDocument();
      expect(onSendChunk).not.toHaveBeenCalled();
      expect(queueOutbox).not.toHaveBeenCalled();
    },
  );

  it.each(['meshtastic', 'meshcore', 'reticulum'] as const)(
    'disables Send later until the draft has text (%s)',
    async (protocol) => {
      const user = userEvent.setup();
      render(
        <ChatComposer
          protocol={protocol}
          viewKey="ch:0"
          isConnected
          allowOutbox
          allowScheduledSend
          showFloodScopeOverride={protocol === 'meshcore'}
          floodScopePresets={protocol === 'meshcore' ? ['#eu'] : undefined}
          queueOutbox={vi.fn().mockResolvedValue({ id: 'out-1' })}
          onSendChunk={vi.fn()}
        />,
      );
      const menuButton =
        protocol === 'meshcore'
          ? screen.getByRole('button', { name: 'Change flood scope for this channel' })
          : screen.getByRole('button', { name: 'Send options' });
      await user.click(menuButton);
      expect(screen.getByRole('menuitem', { name: 'Send later' })).toBeDisabled();
      // Keep the menu open so the menuitem re-renders when the draft becomes non-empty.
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello' } });
      expect(screen.getByRole('menuitem', { name: 'Send later' })).toBeEnabled();
    },
  );

  it('still sends immediately from the main Send control when schedule is enabled', async () => {
    const onSendChunk = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="ch:0"
        isConnected
        allowOutbox
        allowScheduledSend
        queueOutbox={vi.fn().mockResolvedValue({ id: 'out-1' })}
        onSendChunk={onSendChunk}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'now' } });
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onSendChunk).toHaveBeenCalledWith('now', expect.any(Object));
    });
  });

  it('includes Send later in the flood-scope Send menu when both are enabled', async () => {
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox
        allowScheduledSend
        showFloodScopeOverride
        floodScopePresets={['#eu']}
        queueOutbox={vi.fn().mockResolvedValue({ id: 'out-1' })}
        onSendChunk={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'both' } });
    await user.click(screen.getByRole('button', { name: 'Change flood scope for this channel' }));
    expect(screen.getByRole('menuitem', { name: 'Send later' })).toBeEnabled();
    expect(screen.getByRole('option', { name: 'Default scope' })).toBeInTheDocument();
    // fireEvent: portaled menu is off-screen in jsdom (zero button rect).
    fireEvent.click(screen.getByRole('menuitem', { name: 'Send later' }));
    expect(await screen.findByRole('heading', { name: 'Schedule message' })).toBeInTheDocument();
  });

  it('moves focus to the first enabled Send options item on keyboard open', async () => {
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="ch:0"
        isConnected
        allowOutbox
        allowScheduledSend
        queueOutbox={vi.fn().mockResolvedValue({ id: 'out-1' })}
        onSendChunk={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'later' } });
    const chevron = screen.getByRole('button', { name: 'Send options' });
    chevron.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('menuitem', { name: 'Send later' })).toHaveFocus();
  });

  it('returns focus to the Send options chevron on Escape', async () => {
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="ch:0"
        isConnected
        allowOutbox
        allowScheduledSend
        queueOutbox={vi.fn().mockResolvedValue({ id: 'out-1' })}
        onSendChunk={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'later' } });
    const chevron = screen.getByRole('button', { name: 'Send options' });
    chevron.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('menuitem', { name: 'Send later' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menuitem', { name: 'Send later' })).toBeNull();
    expect(chevron).toHaveFocus();
  });

  it('moves focus from the textarea to the Send options chevron on pointer open', async () => {
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshtastic"
        viewKey="ch:0"
        isConnected
        allowOutbox
        allowScheduledSend
        queueOutbox={vi.fn().mockResolvedValue({ id: 'out-1' })}
        onSendChunk={vi.fn()}
      />,
    );
    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, { target: { value: 'later' } });
    textarea.focus();
    expect(textarea).toHaveFocus();
    const chevron = screen.getByRole('button', { name: 'Send options' });
    await user.click(chevron);
    expect(screen.getByRole('menuitem', { name: 'Send later' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Send later' })).not.toHaveFocus();
    expect(chevron).toHaveFocus();
  });

  it('keeps Send later available when flood scopeKey is null', async () => {
    const user = userEvent.setup();
    render(
      <ChatComposer
        protocol="meshcore"
        viewKey="ch:0"
        isConnected
        allowOutbox
        allowScheduledSend
        showFloodScopeOverride
        floodScopeStorageKey={null}
        floodScopePresets={['#eu']}
        queueOutbox={vi.fn().mockResolvedValue({ id: 'out-1' })}
        onSendChunk={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'later' } });
    const chevron = screen.getByRole('button', { name: 'Change flood scope for this channel' });
    expect(chevron).toBeEnabled();
    await user.click(chevron);
    expect(screen.getByRole('menuitem', { name: 'Send later' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Default scope' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Custom scope…' })).toBeDisabled();
  });
});
