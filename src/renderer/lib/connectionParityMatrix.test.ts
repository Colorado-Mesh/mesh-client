import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import {
  CONNECTION_PARITY_MATRIX,
  EXPECTED_PENDING_GAPS,
  listPendingParityGaps,
  PARITY_MECHANISMS,
  type ParityCell,
  type ParityFile,
} from './connectionParityMatrix';
import { loadRendererLibSource, loadRuntimeSource } from './sourceContractTestHelpers';

const SRC_ROOT = join(import.meta.dirname, '../..');

/** Reads the source file a matrix cell points at. Runtime and lib files use the shared loaders. */
function loadParitySource(file: ParityFile): string {
  const [kind, name] = file.split(':') as [string, string];
  switch (kind) {
    case 'runtime':
      return loadRuntimeSource(name);
    case 'lib':
      return loadRendererLibSource(name);
    case 'component':
      return readFileSync(join(SRC_ROOT, 'renderer/components', name), 'utf-8');
    case 'main':
      return readFileSync(join(SRC_ROOT, 'main', name), 'utf-8');
    case 'shared':
      return readFileSync(join(SRC_ROOT, 'shared', name), 'utf-8');
    default:
      throw new Error(`unknown parity file kind: ${file}`);
  }
}

describe('connection parity matrix', () => {
  it.each(REGISTERED_MESH_PROTOCOLS)('has a decision for every mechanism on %s', (protocol) => {
    for (const mechanism of PARITY_MECHANISMS) {
      expect(
        CONNECTION_PARITY_MATRIX[protocol][mechanism],
        `${protocol}:${mechanism}`,
      ).toBeDefined();
    }
  });

  it.each(REGISTERED_MESH_PROTOCOLS)(
    'gives every n/a and pending cell on %s a reason',
    (protocol) => {
      for (const mechanism of PARITY_MECHANISMS) {
        const cell: ParityCell = CONNECTION_PARITY_MATRIX[protocol][mechanism];
        if (cell.status === 'implemented') continue;
        expect(cell.reason.trim().length, `${protocol}:${mechanism}`).toBeGreaterThan(20);
      }
    },
  );

  it('pins the known gap list so every gap change is deliberate', () => {
    expect(listPendingParityGaps()).toEqual(EXPECTED_PENDING_GAPS);
  });

  it.each(
    REGISTERED_MESH_PROTOCOLS.flatMap((protocol) =>
      PARITY_MECHANISMS.map((mechanism) => [protocol, mechanism] as const),
    ),
  )('keeps the implemented symbol for %s:%s in its source file', (protocol, mechanism) => {
    const cell = CONNECTION_PARITY_MATRIX[protocol][mechanism];
    if (cell.status !== 'implemented') return;
    const source = loadParitySource(cell.file);
    expect(source, `${protocol}:${mechanism} expects ${cell.symbol} in ${cell.file}`).toContain(
      cell.symbol,
    );
  });

  it('never leaves a shared-runner protocol with a custom reconnect loop', () => {
    // A protocol that claims the shared runner must actually call it from its runtime.
    for (const protocol of REGISTERED_MESH_PROTOCOLS) {
      const cell = CONNECTION_PARITY_MATRIX[protocol].sharedRunner;
      if (cell.status !== 'implemented') continue;
      expect(loadParitySource(cell.file)).toContain('runLoraRfReconnectAttempt({');
    }
  });
});
