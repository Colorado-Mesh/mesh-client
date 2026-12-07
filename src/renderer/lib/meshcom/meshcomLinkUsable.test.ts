import { afterEach, describe, expect, it } from 'vitest';

import { setConnection, useConnectionStore } from '../../stores/connectionStore';
import type { ConnectionStatus } from '../types';
import { isMeshcomLinkUsable } from './meshcomLinkUsable';

const ID = 'meshcom-identity-1';

describe('isMeshcomLinkUsable', () => {
  afterEach(() => {
    useConnectionStore.setState({ connections: {} });
  });

  it('treats an identity with no connection record as usable (do not block first connect)', () => {
    expect(isMeshcomLinkUsable(ID)).toBe(true);
  });

  it.each(['connecting', 'connected', 'configured'] as ConnectionStatus[])(
    'allows device commands while %s',
    (status) => {
      setConnection(ID, { status });
      expect(isMeshcomLinkUsable(ID)).toBe(true);
    },
  );

  it.each(['disconnected', 'reconnecting', 'stale'] as ConnectionStatus[])(
    'blocks device commands while %s',
    (status) => {
      setConnection(ID, { status });
      expect(isMeshcomLinkUsable(ID)).toBe(false);
    },
  );
});
