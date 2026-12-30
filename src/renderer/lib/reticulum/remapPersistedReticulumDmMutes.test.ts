// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { useReticulumIdentityActivityStore } from '@/renderer/stores/reticulumIdentityActivityStore';
import { useReticulumIdentityStore } from '@/renderer/stores/reticulumIdentityStore';

import { loadMutedViews } from '../chatPanelProtocolStorage';
import { saveConversationMutes } from '../conversationMuteStorage';
import { LXST_TELEPHONY_ASPECT } from '../reticulumVoiceCapability';
import {
  clearReticulumHashRegistry,
  registerReticulumDestinationHash,
  reticulumHashToNodeId,
} from './destHash';
import { remapPersistedReticulumDmMutes } from './remapPersistedReticulumDmMutes';
import { LXMF_DELIVERY_ASPECT } from './resolveReticulumChatLxmfDest';

describe('remapPersistedReticulumDmMutes', () => {
  const telephony = 'ab'.repeat(16);
  const lxmf = 'cd'.repeat(16);
  const identity = 'ef'.repeat(16);
  const telephonyId = reticulumHashToNodeId(telephony);
  const lxmfId = reticulumHashToNodeId(lxmf);

  beforeEach(() => {
    localStorage.clear();
    clearReticulumHashRegistry();
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
    useReticulumIdentityStore.getState().setIdentity({
      configured: true,
      identity_hash: '1'.repeat(32),
      lxmf_hash: '2'.repeat(32),
    });
  });

  it('moves a telephony mute onto the canonical LXMF key', () => {
    registerReticulumDestinationHash(telephonyId, telephony);
    registerReticulumDestinationHash(lxmfId, lxmf);
    expect(saveConversationMutes('reticulum', new Set(), new Set([`dm:${telephonyId}`]))).toBe(
      true,
    );
    useReticulumIdentityActivityStore.setState({
      byDestination: new Map([
        [
          telephony,
          [
            {
              destination_hash: telephony,
              aspect: LXST_TELEPHONY_ASPECT,
              identity_hash: identity,
              last_seen: 1,
            },
          ],
        ],
        [
          lxmf,
          [
            {
              destination_hash: lxmf,
              aspect: LXMF_DELIVERY_ASPECT,
              identity_hash: identity,
              last_seen: 2,
            },
          ],
        ],
      ]),
    });

    expect(remapPersistedReticulumDmMutes()).toBe(true);
    expect(loadMutedViews('reticulum')).toEqual(new Set([`dm:${lxmfId}`]));
  });
});
