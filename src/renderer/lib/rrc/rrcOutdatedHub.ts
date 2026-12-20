import type { RrcHubInfo } from '@/shared/rrc-types';

/** True when the last hub announce lacked a Reticulum 1.6 stamp extension. */
export function isOutdatedRrcHub(hub: Pick<RrcHubInfo, 'announce_stamped'> | undefined): boolean {
  return hub?.announce_stamped === false;
}
