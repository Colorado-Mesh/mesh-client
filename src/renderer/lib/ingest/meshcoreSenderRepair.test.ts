import { beforeEach, describe, expect, it } from 'vitest';

import { useMessageStore } from '../../stores/messageStore';
import { meshcoreChatStubNodeIdFromDisplayName } from '../meshcoreUtils';
import { repairMeshcoreChannelSenderIdsInStore } from './meshcoreSenderRepair';

const ID = 'meshcore-test';

describe('repairMeshcoreChannelSenderIdsInStore', () => {
  beforeEach(() => {
    useMessageStore.setState({ messages: {} });
  });

  it('repairs sender_id 0 when display name prefix is present', () => {
    const stubId = meshcoreChatStubNodeIdFromDisplayName('Alice');
    useMessageStore.setState({
      messages: {
        [ID]: {
          'ch:0:100': {
            id: 'ch:0:100',
            from: 0,
            senderName: 'Alice',
            to: 0,
            payload: 'Alice: hello',
            channelIndex: 0,
            timestamp: 100_000,
          },
        },
      },
    });

    repairMeshcoreChannelSenderIdsInStore(ID);

    expect(useMessageStore.getState().messages[ID]['ch:0:100'].from).toBe(stubId);
  });

  it('recovers a sender from a wire prefix when the stored sender name is empty', () => {
    const stubId = meshcoreChatStubNodeIdFromDisplayName('Alice');
    useMessageStore.setState({
      messages: {
        [ID]: {
          'ch:0:102': {
            id: 'ch:0:102',
            from: 0,
            senderName: '',
            to: 0,
            payload: 'Alice: hello',
            channelIndex: 0,
            timestamp: 102_000,
          },
        },
      },
    });

    repairMeshcoreChannelSenderIdsInStore(ID);

    const row = useMessageStore.getState().messages[ID]['ch:0:102'];
    expect(row.from).toBe(stubId);
    expect(row.senderName).toBe('Alice');
  });

  it('does not invent a sender from a colon in an unknown row body', () => {
    useMessageStore.setState({
      messages: {
        [ID]: {
          'ch:0:101': {
            id: 'ch:0:101',
            from: 0,
            senderName: 'Unknown',
            to: 0,
            payload: 'Re: hello',
            channelIndex: 0,
            timestamp: 101_000,
          },
        },
      },
    });

    repairMeshcoreChannelSenderIdsInStore(ID);

    const row = useMessageStore.getState().messages[ID]['ch:0:101'];
    expect(row.from).toBe(0);
    expect(row.senderName).toBe('Unknown');
    expect(row.payload).toBe('Re: hello');
  });
});
