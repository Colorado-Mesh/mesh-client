/** Its own file: the driver has to load the mocked module here for the first time. */
import { expect, it, vi } from 'vitest';

import { ensureOfflineProtocolIdentities } from '../offlineProtocolIdentities';
import { meshcomProtocol } from '../protocols/MeshComProtocol';
import { connectionDriver } from './ConnectionDriver';

// In the built app a module that loads on use takes a moment. Here it would not.
vi.mock('../meshcom/meshcomOperatorCallsign', async (importOriginal) => {
  await new Promise((resolve) => setTimeout(resolve, 5));
  return importOriginal();
});

it('listens to a MeshCom radio before its link can report that it dropped', async () => {
  ensureOfflineProtocolIdentities();
  const order: string[] = [];
  vi.spyOn(meshcomProtocol, 'createDevice').mockImplementation(() => {
    // The link drops right after it opened.
    setTimeout(() => order.push('drop'), 0);
    return Promise.resolve({ operatorCallsign: '' });
  });
  vi.spyOn(meshcomProtocol, 'destroyDevice').mockResolvedValue(undefined);
  vi.spyOn(meshcomProtocol, 'subscribe').mockImplementation(() => {
    order.push('subscribe');
    return () => {};
  });

  const { identityId } = await connectionDriver.connect('meshcom', {
    type: 'tcp',
    host: '127.0.0.1',
  });
  await vi.waitFor(() => {
    expect(order).toContain('drop');
  });

  expect(order).toEqual(['subscribe', 'drop']);
  await connectionDriver.disconnect(identityId);
});
