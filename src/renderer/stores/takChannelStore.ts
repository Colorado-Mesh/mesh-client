import { create } from 'zustand';

import type { ChannelIdentityProtocol } from '@/shared/channelIdentityKey';
import type { TakDmProtocol } from '@/shared/tak-types';

import type { IdentityId } from '../lib/types';

/** One configured channel on a radio, as TAK sees it. */
export interface TakChannelInfo {
  protocol: ChannelIdentityProtocol;
  index: number;
  /** Channel identity key (`channelIdentityKey.ts`); the ATAK contact's uid comes from it. */
  key: string;
  /** Name shown in mesh-client. */
  name: string;
  /** Name of the channel's contact in ATAK, e.g. `#MC Public`. */
  atakName: string;
}

interface TakChannelStoreState {
  /** Each radio's configured channels, in slot order. */
  channelsByIdentity: Record<IdentityId, readonly TakChannelInfo[]>;
  /** The radio TAK uses for each protocol: the one whose channels it serves and DMs it sends. */
  radioByProtocol: Partial<Record<TakDmProtocol, IdentityId>>;
}

export const useTakChannelStore = create<TakChannelStoreState>()(() => ({
  channelsByIdentity: {},
  radioByProtocol: {},
}));

const NO_CHANNELS: readonly TakChannelInfo[] = [];

function sameChannels(a: readonly TakChannelInfo[], b: readonly TakChannelInfo[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (c, i) =>
        c.index === b[i].index &&
        c.key === b[i].key &&
        c.name === b[i].name &&
        c.atakName === b[i].atakName,
    )
  );
}

/** Publish a radio's channel list; an equal list leaves the store untouched. */
export function setTakChannels(identityId: IdentityId, channels: readonly TakChannelInfo[]): void {
  useTakChannelStore.setState((s) => {
    const prev = s.channelsByIdentity[identityId] ?? NO_CHANNELS;
    if (sameChannels(prev, channels)) return s;
    return { channelsByIdentity: { ...s.channelsByIdentity, [identityId]: channels } };
  });
}

/** Remove a radio identity's cached channel list (e.g. on radio switch or unmount). */
export function clearTakChannels(identityId: IdentityId): void {
  useTakChannelStore.setState((s) => {
    if (!Object.hasOwn(s.channelsByIdentity, identityId)) return s;
    const rest = Object.fromEntries(
      Object.entries(s.channelsByIdentity).filter(([id]) => id !== identityId),
    ) as Record<IdentityId, readonly TakChannelInfo[]>;
    return { channelsByIdentity: rest };
  });
}

export function getTakChannels(identityId: IdentityId): readonly TakChannelInfo[] {
  return useTakChannelStore.getState().channelsByIdentity[identityId] ?? NO_CHANNELS;
}

/** Record the radio TAK uses for `protocol`, pruning any switched-away identity's stale channels. */
export function setTakRadio(protocol: TakDmProtocol, identityId: IdentityId | null): void {
  useTakChannelStore.setState((s) => {
    const prevIdentity = s.radioByProtocol[protocol] ?? null;
    if (prevIdentity === identityId) return s;
    const others = Object.fromEntries(
      Object.entries(s.radioByProtocol).filter(([p]) => p !== protocol),
    ) as Partial<Record<TakDmProtocol, IdentityId>>;
    const radioByProtocol = identityId ? { ...others, [protocol]: identityId } : others;
    if (prevIdentity && Object.hasOwn(s.channelsByIdentity, prevIdentity)) {
      const remainingChannels = Object.fromEntries(
        Object.entries(s.channelsByIdentity).filter(([id]) => id !== prevIdentity),
      ) as Record<IdentityId, readonly TakChannelInfo[]>;
      return { radioByProtocol, channelsByIdentity: remainingChannels };
    }
    return { radioByProtocol };
  });
}

export function getTakRadio(protocol: TakDmProtocol): IdentityId | undefined {
  return useTakChannelStore.getState().radioByProtocol[protocol];
}
