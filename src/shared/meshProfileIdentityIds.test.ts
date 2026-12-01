import { describe, expect, it } from 'vitest';

import { MESH_PROFILE_DEFAULT_ID, meshProfileMtMcIdentityIds } from './meshProfileIdentityIds';
import {
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from './offlineProtocolIdentityIds';

describe('meshProfileMtMcIdentityIds', () => {
  it('maps default Home profile to offline slots', () => {
    expect(meshProfileMtMcIdentityIds(MESH_PROFILE_DEFAULT_ID)).toEqual({
      meshtastic: OFFLINE_MESHTASTIC_IDENTITY_ID,
      meshcore: OFFLINE_MESHCORE_IDENTITY_ID,
    });
  });

  it('produces stable distinct ids for other profiles', () => {
    const a = meshProfileMtMcIdentityIds('abc-123');
    const b = meshProfileMtMcIdentityIds('xyz-456');
    expect(a.meshtastic).toContain('abc-123');
    expect(b.meshcore).toContain('xyz-456');
    expect(a.meshtastic).not.toBe(b.meshtastic);
  });
});
