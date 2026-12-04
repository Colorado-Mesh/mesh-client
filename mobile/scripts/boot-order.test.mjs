// Boot (mobile/src/main.tsx) must not wait on notification plugin setup before it loads the
// renderer: on the iOS 27.2 simulator in CI a plugin call there never settled and the app stayed
// on its boot screen. The stand-in itself is installed synchronously by installMobileNotifications.
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const MAIN = path.resolve(import.meta.dirname, '../src/main.tsx');
const main = readFileSync(MAIN, 'utf8');

describe('mobile boot order', () => {
  it('starts notification setup without awaiting it, before the renderer is imported', () => {
    const call = main.indexOf('installMobileNotifications()');
    const renderer = main.indexOf("import('@/renderer/main')");
    if (call < 0 || renderer < 0) throw new Error('boot markers not found in main.tsx');
    expect(call).toBeLessThan(renderer);
    expect(main).not.toMatch(/await\s+installMobileNotifications\(/);
  });
});
