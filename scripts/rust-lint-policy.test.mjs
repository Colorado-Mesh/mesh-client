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
    const clippyStep = (name) => {
      const start = sidecarCi.indexOf(`- name: ${name}`);
      expect(start, `${name} step`).toBeGreaterThanOrEqual(0);
      const next = sidecarCi.indexOf('\n      - name:', start + 1);
      return sidecarCi.slice(start, next === -1 ? undefined : next);
    };
    const stubStep = clippyStep('cargo clippy (stub)');
    expect(stubStep).toContain('cargo clippy --all-targets --locked -- -D warnings');
    expect(stubStep).not.toContain('--features');
    const fullStep = clippyStep('cargo clippy (rns-stack)');
    expect(fullStep).toContain('cargo clippy --all-targets --locked');
    expect(fullStep).toContain('--features rns-stack,rns-ble,rns-rnode-tcp');
    expect(fullStep).toContain('-- -D warnings');
  });

  it('routes staged Rust through Semgrep and ast-grep and enables Rust rules', () => {
    expect(semgrep).toContain("'p/rust'");
    expect(sgconfig).toContain('Rust:');
    expect(sgconfig).toContain("'*.rs'");
    expect(precommit).toMatch(/\*\.rs\)/);
  });
});
