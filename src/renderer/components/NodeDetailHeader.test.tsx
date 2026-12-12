import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { writeClipboardText } from '@/renderer/lib/writeClipboardText';

import { useBlockStore } from '../stores/blockStore';
import { useWatchedNodesStore } from '../stores/watchedNodesStore';
import { NodeDetailHeader } from './NodeDetailHeader';

vi.mock('@/renderer/lib/writeClipboardText', () => ({
  writeClipboardText: vi.fn().mockResolvedValue(undefined),
}));

const PUBKEY = 'a7faa4ae75ccd5b349ff0123456789abcdef0123456789abcdef0123456789ab';

describe('NodeDetailHeader', () => {
  beforeEach(() => {
    useBlockStore.setState({ byProtocol: {} });
    useWatchedNodesStore.setState({ watchedNodeIds: new Set() });
    vi.mocked(writeClipboardText).mockClear();
  });

  it('pins close/favorite top-right and keeps Watch/Block under identity', async () => {
    const user = userEvent.setup();
    const onPublicKeyCopied = vi.fn();
    render(
      <NodeDetailHeader
        displayName="FNL-LONGM-NV0N-RE-0647"
        nodeId={0x647}
        protocol="meshcore"
        isMeshcoreProtocol
        hwModel="Repeater"
        longName="FNL-LONGM-NV0N-RE-0647"
        shortName="FNL-L"
        favorited={false}
        closeLabel="Close details"
        onClose={vi.fn()}
        onToggleFavorite={vi.fn()}
        onPublicKeyCopied={onPublicKeyCopied}
        showsNodeNumHexId={false}
        hexId="!00000647"
        headerHopsDisplay={0}
        hopsFromTrace={false}
        headerHardwareSubtitle="Repeater"
        nodeIsBot={false}
        mqttIgnored={false}
        awaitingNodeInfo={false}
        contactPubkey={PUBKEY}
        contactOnRadio={true}
        radioContactCount={null}
        radioContactCritical={90}
        radioContactMax={100}
        bearingRange={{ bearing: '168°', distance: '47 ft' }}
        nodeStatusUi={{
          label: 'Online',
          dotClass: 'bg-brand-green',
          textClass: 'text-brand-green',
        }}
        blockPublicKeyHex={PUBKEY}
      />,
    );

    const titleRow = screen.getByTestId('node-detail-title-row');
    const titleActions = screen.getByTestId('node-detail-title-actions');
    const identity = screen.getByTestId('node-detail-identity');
    const actions = screen.getByTestId('node-detail-header-actions');
    const close = screen.getByRole('button', { name: 'Close details' });
    const favorite = screen.getByRole('button', { name: 'Add to favorites' });
    const watch = screen.getByRole('button', { name: 'Watch' });

    expect(titleActions).toContainElement(close);
    expect(titleActions).toContainElement(favorite);
    expect(actions).toContainElement(watch);
    expect(actions).not.toContainElement(close);
    expect(
      titleRow.compareDocumentPosition(identity) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      identity.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(close.compareDocumentPosition(identity) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const pubkeyEl = screen.getByText(PUBKEY);
    expect(pubkeyEl).toHaveTextContent(PUBKEY);
    expect(screen.getByTestId('node-detail-pubkey')).toContainElement(pubkeyEl);
    expect(screen.getByTestId('node-bearing-range')).toHaveTextContent('168°');
    expect(screen.getByText('0 hops')).toBeInTheDocument();
    expect(screen.getByTitle('Has public key (no direct messages)')).toHaveTextContent('Key');
    expect(screen.getByText('Synced')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Block:/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Copy public key' }));
    expect(writeClipboardText).toHaveBeenCalledWith(PUBKEY);
    expect(onPublicKeyCopied).toHaveBeenCalledOnce();
  });
});
