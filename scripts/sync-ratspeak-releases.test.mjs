// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  persistenceExportsDurableApis,
  sanitizeVendoredVault,
  shouldRefreshVaultAgainstReticulum,
  vaultNeedsDurablePersistence,
} from './sync-ratspeak-releases.mjs';

describe('vaultNeedsDurablePersistence', () => {
  it('detects DurableFileReceipt / durable_* imports', () => {
    expect(
      vaultNeedsDurablePersistence(
        'use rns_identity::persistence::{DurableFileReceipt, durable_write};',
      ),
    ).toBe(true);
    expect(vaultNeedsDurablePersistence('fn durable_remove(path: &Path) {}')).toBe(true);
    expect(vaultNeedsDurablePersistence('DurableCommitPhase::NotCommitted')).toBe(true);
  });

  it('returns false for the pre-durable vault surface', () => {
    expect(
      vaultNeedsDurablePersistence('pub fn encrypt_identity(passcode: &str, key: &[u8; 64]) {}'),
    ).toBe(false);
  });
});

const FULL_DURABLE_EXPORTS =
  'pub use strict::{DurableFileReceipt, DurableCommitPhase, durable_write, durable_remove};';

describe('persistenceExportsDurableApis', () => {
  it('requires all four durable symbols', () => {
    expect(persistenceExportsDurableApis(FULL_DURABLE_EXPORTS)).toBe(true);
    expect(persistenceExportsDurableApis('pub use strict::{DurableFileReceipt};')).toBe(false);
    expect(persistenceExportsDurableApis('fn read_file_bounded() {}')).toBe(false);
  });

  it('rejects a partial export set missing a required symbol', () => {
    expect(
      persistenceExportsDurableApis(
        'pub use strict::{DurableFileReceipt, durable_write, durable_remove};',
      ),
    ).toBe(false);
    expect(
      persistenceExportsDurableApis(
        'pub use strict::{DurableFileReceipt, DurableCommitPhase, durable_write};',
      ),
    ).toBe(false);
  });
});

describe('shouldRefreshVaultAgainstReticulum', () => {
  it('allows refresh when vault does not need durable APIs', () => {
    expect(shouldRefreshVaultAgainstReticulum('encrypt_identity', '')).toBe(true);
  });

  it('holds vault when durable APIs are missing from the pin', () => {
    expect(
      shouldRefreshVaultAgainstReticulum(
        'use DurableFileReceipt; durable_write(path, bytes)',
        'mod tests {}',
      ),
    ).toBe(false);
  });

  it('refreshes when the pin exports durable APIs', () => {
    expect(
      shouldRefreshVaultAgainstReticulum(
        'DurableFileReceipt + durable_write',
        FULL_DURABLE_EXPORTS,
      ),
    ).toBe(true);
  });
});

describe('sanitizeVendoredVault', () => {
  it('rewrites the upstream temp_dir helper to tempfile', () => {
    const upstream = `    use std::sync::atomic::{AtomicU64, Ordering};
    static REVEAL_TEST_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_id_dir(tag: &str) -> std::path::PathBuf {
        let n = REVEAL_TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("ratspeak-vault-{tag}-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }`;
    const rewritten = sanitizeVendoredVault(upstream);
    expect(rewritten).toContain('tempfile::Builder::new()');
    expect(rewritten).not.toContain('std::env::temp_dir');
  });

  it('propagates a failed PIN-attempt reset after a successful counted unlock', () => {
    const upstream = `            Ok(unlocked) => {
                if write_pin_attempts(&counter, 0).is_err() {
                    tracing::warn!(
                        reason = "pin_count_not_cleared",
                        "could not clear the wrong-PIN count"
                    );
                }
                Ok(unlocked)
            }`;
    const rewritten = sanitizeVendoredVault(upstream);
    expect(rewritten).toContain('write_pin_attempts(&counter, 0)?;');
    expect(rewritten).not.toContain('pin_count_not_cleared');
  });

  it('leaves an already-rewritten vault unchanged', () => {
    const local = `    fn temp_id_dir(tag: &str) -> std::path::PathBuf {
        tempfile::Builder::new()
            .prefix(&format!("ratspeak-vault-{tag}-"))
            .tempdir()
            .unwrap()
            .keep()
    }`;
    expect(sanitizeVendoredVault(local)).toBe(local);
  });
});
