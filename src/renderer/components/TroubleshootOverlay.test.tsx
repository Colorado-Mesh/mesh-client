import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/renderer/lib/connectionHostContext', () => ({
  collectConnectionHostContext: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/renderer/components/ConnectionFindingAction', () => ({
  ConnectionFindingAction: ({ onRun }: { onRun: () => void }) => (
    <button type="button" data-testid="finding-action" onClick={onRun} />
  ),
}));
vi.mock('@/renderer/components/HelpAiEnableNudge', () => ({
  HelpAiEnableNudge: ({ variant }: { variant: string }) => (
    <div data-testid="ai-nudge">{variant}</div>
  ),
}));
vi.mock('@/renderer/components/HelpTopicDocsLink', () => ({
  HelpTopicDocsLink: ({ topicId }: { topicId: string }) => (
    <span data-testid="docs-link">{topicId}</span>
  ),
}));

import {
  collectConnectionHostContext,
  type ConnectionHostContext,
} from '@/renderer/lib/connectionHostContext';
import { registerTroubleshooterActions } from '@/renderer/lib/connectionTroubleshooterActions';
import { logAnalyzeSummaryKey } from '@/renderer/lib/logAnalysisAiMessages';
import { TROUBLESHOOT_GUIDE_FAMILIES } from '@/renderer/lib/troubleshootGuideFamilies';
import { useAiSummaryStore } from '@/renderer/stores/aiSummaryStore';
import { useTroubleshootStore } from '@/renderer/stores/troubleshootStore';
import type { AiProviderStatus } from '@/shared/ai-types';

import TroubleshootOverlay from './TroubleshootOverlay';

const originalFetchLines = window.electronAPI.log.getRecentLines;

function enabledStatus(engine: AiProviderStatus['engine'] = 'os'): AiProviderStatus {
  return {
    enabled: true,
    engine,
    wireFormat: null,
    baseUrl: '',
    model: '',
    hasApiKey: false,
    timeoutSeconds: 120,
    maxCollectedMessages: 2000,
    allowRemote: false,
    isRemote: false,
    localEngine: { ready: false, modelId: null, downloading: false },
    mlxHelperAvailable: false,
    mlxHelperStatus: 'unsupported',
    mlxHelperReason: null,
    osAi: { available: true, platform: 'apple-foundation-models' },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.electronAPI.log.getRecentLines = vi.fn().mockResolvedValue([]);
  useTroubleshootStore.setState({
    open: true,
    tab: 'now',
    focusTopicId: null,
    protocol: 'meshtastic',
  });
  useAiSummaryStore.setState({ status: null, cachedEnabled: false, summaries: {} });
});
afterEach(() => {
  window.electronAPI.log.getRecentLines = originalFetchLines;
  useTroubleshootStore.setState({ open: false });
});

describe('TroubleshootOverlay', () => {
  it('closes from the close button and backdrop, and renders the empty Now tab', async () => {
    render(<TroubleshootOverlay />);
    await waitFor(() => {
      expect(window.electronAPI.log.getRecentLines).toHaveBeenCalled();
    });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'help.panelTitle' })).toBeTruthy();
    expect(screen.getByTestId('ai-nudge').textContent).toBe('inline');

    fireEvent.click(screen.getByRole('button', { name: 'help.panelCloseAria' }));
    expect(useTroubleshootStore.getState().open).toBe(false);
    const closed = render(<TroubleshootOverlay />);
    expect(closed.container.textContent).toBe('');

    useTroubleshootStore.getState().openTroubleshoot({ tab: 'now', protocol: 'meshtastic' });
    const { container: reopened } = render(<TroubleshootOverlay />);
    fireEvent.mouseDown(reopened.firstElementChild!);
    expect(useTroubleshootStore.getState().open).toBe(false);
  });

  it('repairs the radio that was checked, and forgets it for another protocol', async () => {
    const collect = vi.mocked(collectConnectionHostContext);
    collect.mockResolvedValueOnce({
      protocol: 'meshtastic',
      windowsPairState: 'unpaired',
      windowsPairStatePeripheralId: 'id of Radio A',
      serialHolders: [],
      logCategoryIds: [],
      mcLSamples: [],
      previousMcLSamples: [],
      snapshotWarningCodes: [],
    } as unknown as ConnectionHostContext);
    const repair = vi.fn();
    const off = registerTroubleshooterActions('meshtastic', { repair_device: repair });
    try {
      render(<TroubleshootOverlay />);

      fireEvent.click(await screen.findByTestId('finding-action'));

      await waitFor(() => {
        expect(repair.mock.calls).toEqual([['unpaired', 'id of Radio A']]);
      });

      act(() => {
        useTroubleshootStore.setState({ protocol: 'meshcore' });
      });

      expect(screen.queryByTestId('finding-action')).toBeNull();
    } finally {
      off();
    }
  });

  it('switches tabs, filters browse topics, and walks the guide pick/results flow', () => {
    render(<TroubleshootOverlay />);
    expect(screen.getByRole('tab', { name: 'help.tabNow' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    fireEvent.click(screen.getByRole('tab', { name: 'help.tabBrowse' }));
    expect(useTroubleshootStore.getState().tab).toBe('browse');
    const search = screen.getByRole('searchbox', { name: 'help.browseSearchPlaceholder' });
    fireEvent.change(search, { target: { value: 'zzzz-no-such-topic-zzzz' } });
    expect(screen.getByText('help.browseEmpty')).toBeTruthy();
    fireEvent.change(search, { target: { value: '' } });
    expect(screen.queryByText('help.browseEmpty')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'help.tabGuide' }));
    expect(screen.getByText('help.guideIntro')).toBeTruthy();
    const continueButton = screen.getByRole('button', { name: 'help.guideContinueAria' });
    expect(continueButton.hasAttribute('disabled')).toBe(true);
    const family = TROUBLESHOOT_GUIDE_FAMILIES[0];
    fireEvent.click(screen.getByRole('button', { name: `help.guideFamilies.${family}` }));
    fireEvent.click(continueButton);
    expect(screen.getByText('help.guideResultsHeading')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'help.guideBack' }));
    expect(screen.getByText('help.guideFamilyHeading')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'help.tabGuide' }));
    fireEvent.click(screen.getByRole('button', { name: `help.guideFamilies.${family}` }));
    fireEvent.click(screen.getByRole('button', { name: 'help.guideContinueAria' }));
    fireEvent.click(screen.getByRole('button', { name: 'help.guideOpenAnalyze' }));
    expect(useTroubleshootStore.getState().tab).toBe('now');
  });

  it('offers AI setup when unavailable and renders a summary when AI is ready', () => {
    const first = render(<TroubleshootOverlay />);
    fireEvent.click(screen.getByRole('tab', { name: 'help.tabAi' }));
    expect(screen.getByTestId('ai-nudge').textContent).toBe('panel');
    first.unmount();

    useAiSummaryStore.setState({ status: enabledStatus('os') });
    useAiSummaryStore.setState({
      summaries: {
        [logAnalyzeSummaryKey('meshtastic')]: {
          requestId: 'r1',
          text: 'Diagnosis text',
          streaming: false,
          truncated: true,
        } as never,
      },
    });
    render(<TroubleshootOverlay />);
    fireEvent.click(screen.getByRole('tab', { name: 'help.tabAi' }));
    expect(screen.getByText('Diagnosis text')).toBeTruthy();
    expect(screen.getByText('aiSummary.truncated')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'common.dismiss' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'common.cancel' }).hasAttribute('disabled')).toBe(
      true,
    );
  });
});
