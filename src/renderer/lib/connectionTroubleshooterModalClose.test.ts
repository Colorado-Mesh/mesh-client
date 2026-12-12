import { describe, expect, it, vi } from 'vitest';

import {
  registerConnectionTroubleshooterModalClose,
  requestCloseConnectionTroubleshooterModal,
} from './connectionTroubleshooterModalClose';

describe('connectionTroubleshooterModalClose', () => {
  it('invokes the registered closer and clears on unregister', () => {
    const close = vi.fn();
    const unregister = registerConnectionTroubleshooterModalClose(close);
    requestCloseConnectionTroubleshooterModal();
    expect(close).toHaveBeenCalledTimes(1);
    unregister();
    requestCloseConnectionTroubleshooterModal();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
