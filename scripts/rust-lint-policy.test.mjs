// Regression guard for Rust lint and structural-rule coverage.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const cargo = readFileSync('reticulum-sidecar/Cargo.toml', 'utf8');
const sidecarGate = readFileSync('scripts/check-reticulum-sidecar.sh', 'utf8');
const sidecarCi = readFileSync('.github/workflows/reticulum-sidecar.yaml', 'utf8');
const sgconfig = readFileSync('sgconfig.yml', 'utf8');
const semgrep = readFileSync('scripts/check-semgrep.mjs', 'utf8');
const precommit = readFileSync('.githooks/pre-commit', 'utf8');

describe('Rust lint policy', () => {
  it('keeps Clippy all+pedantic enabled and runs both feature configurations with denied warnings', () => {
    expect(cargo).toContain('all = { level = "warn", priority = -1 }');
    expect(cargo).toContain('pedantic = { level = "warn", priority = -1 }');
    expect(sidecarGate).toContain('cargo clippy --all-targets --locked -- -D warnings');
    expect(sidecarGate).toContain('--features "${RNS_FEATURES}" -- -D warnings');
    expect(sidecarCi).toContain('cargo clippy --all-targets --locked -- -D warnings');
    expect(sidecarCi).toContain('--features rns-stack,rns-ble,rns-rnode-tcp');
  });

  it('routes staged Rust through Semgrep and ast-grep and enables Rust rules', () => {
    expect(semgrep).toContain("'p/rust'");
    expect(sgconfig).toContain('Rust:');
    expect(sgconfig).toContain("'*.rs'");
    expect(precommit).toMatch(/\*\.rs\)/);
  });
});
