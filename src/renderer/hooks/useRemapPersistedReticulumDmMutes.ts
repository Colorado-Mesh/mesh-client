import { useEffect } from 'react';

import { remapPersistedReticulumDmMutes } from '../lib/reticulum/remapPersistedReticulumDmMutes';
import { useReticulumIdentityActivityStore } from '../stores/reticulumIdentityActivityStore';
import { useReticulumIdentityStore } from '../stores/reticulumIdentityStore';
import { useReticulumPeerStore } from '../stores/reticulumPeerStore';

/**
 * Keep conversation mutes on canonical LXMF keys while Reticulum Chat is parked.
 * Mount once from App so InactiveProtocolNotifier sees the migrated key without
 * resubscribing parked ChatPanels to announce stores.
 */
export function useRemapPersistedReticulumDmMutes(): void {
  useEffect(() => {
    remapPersistedReticulumDmMutes();
    let peersRevision = useReticulumPeerStore.getState().peersRevision;
    const unsubscribers = [
      useReticulumIdentityActivityStore.subscribe(() => {
        remapPersistedReticulumDmMutes();
      }),
      useReticulumPeerStore.subscribe((state) => {
        if (state.peersRevision === peersRevision) return;
        peersRevision = state.peersRevision;
        remapPersistedReticulumDmMutes();
      }),
      useReticulumIdentityStore.subscribe(() => {
        remapPersistedReticulumDmMutes();
      }),
    ];
    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe();
    };
  }, []);
}
