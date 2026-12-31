import { beforeEach, describe, expect, it } from 'vitest';

import {
  getChatUiMessageGauges,
  recordChatUiMessages,
  resetChatUiMessageMetricsForTests,
} from './chatUiMessageMetrics';

describe('chatUiMessageMetrics', () => {
  beforeEach(() => {
    resetChatUiMessageMetricsForTests();
  });

  it('tracks current lengths and only counts new array identities', () => {
    const first = [{ id: 1 }];
    recordChatUiMessages('meshcore', first);
    recordChatUiMessages('meshcore', first);
    recordChatUiMessages('meshcore', [{ id: 1 }, { id: 2 }]);
    recordChatUiMessages('reticulum', []);
    expect(getChatUiMessageGauges()).toMatchObject({
      'ui.msg.meshcore': 2,
      'ui.msg.reticulum': 0,
      'ui.msg.meshtastic': 0,
      'ui.msgArrayCreated': 3,
    });
  });
});
