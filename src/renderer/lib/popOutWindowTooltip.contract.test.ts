import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../../..');

/**
 * Pop-out entries are separate documents from App.tsx. IconButton tooltips rely on
 * `title` + GlobalInstantTooltip (Electron delays native titles); HelpTooltip is separate.
 */
describe('pop-out window tooltips', () => {
  it.each(['src/renderer/satellitePanelWindow.tsx', 'src/renderer/liveMapWindow.tsx'] as const)(
    '%s mounts GlobalInstantTooltip beside the panel root',
    (relPath) => {
      const source = readFileSync(join(ROOT, relPath), 'utf8');
      expect(source).toContain("from './components/GlobalInstantTooltip'");
      expect(source).toMatch(/<GlobalInstantTooltip\s*\/>/);
    },
  );
});
