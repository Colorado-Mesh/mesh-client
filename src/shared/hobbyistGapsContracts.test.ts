import { describe, expect, it } from 'vitest';

import {
  HOBBYIST_SETTING_KEYS,
  LOCAL_API_BIND_HOST,
  LOCAL_API_DEFAULT_PORT,
  LOCAL_API_IPC,
  LOCAL_API_ROUTES,
  MESH_PROFILE_IPC,
  WARDRIVE_IPC,
} from './hobbyistGapsContracts';

describe('hobbyistGapsContracts', () => {
  it('keeps local API auth setting key distinct from server enable', () => {
    expect(HOBBYIST_SETTING_KEYS.localApiEnabled).toBe('localApi.enabled');
    expect(HOBBYIST_SETTING_KEYS.localApiAuthEnabled).toBe('localApi.authEnabled');
    expect(LOCAL_API_DEFAULT_PORT).toBe(18_765);
  });

  it('exposes stable IPC and route literals', () => {
    expect(MESH_PROFILE_IPC.setActive).toBe('meshProfile:setActive');
    expect(LOCAL_API_IPC.setCredentials).toBe('localApi:setCredentials');
    expect(WARDRIVE_IPC.export).toBe('wardrive:export');
    expect(LOCAL_API_ROUTES.health).toBe('/api/v1/health');
    expect(LOCAL_API_BIND_HOST).toBe('127.0.0.1');
  });
});
