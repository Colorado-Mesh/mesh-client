import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

const updateScriptPath = fileURLToPath(new URL('./update.sh', import.meta.url));
const updateScript = readFileSync(updateScriptPath, 'utf8');
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

/** @type {string[]} */
const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // catch-no-log-ok best-effort temp cleanup
    }
  }
});

/**
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [cwd]
 * @param {string} [scriptPath]
 */
function runUpdate(args, env = {}, cwd = repoRoot, scriptPath = updateScriptPath) {
  return spawnSync('bash', [scriptPath, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

describe('update.sh Reticulum stack functionality check', () => {
  it('watches the patched mqtt-packet dependency for upstream updates', () => {
    expect(updateScript).toMatch(/WATCH_ENTRIES=\([\s\S]*'mqtt-packet\|mqtt-packet\|/);
  });

  it('prepares and requires every rs path dependency before the full-feature build', () => {
    const rebuildFunction = updateScript.match(
      /rebuild_reticulum_sidecar\(\) \{([\s\S]*?)^\}/m,
    )?.[1];

    expect(rebuildFunction).toBeDefined();
    expect(rebuildFunction).toContain('bash scripts/clone-ratspeak-stack.sh');
    expect(rebuildFunction).toContain('../.rsstack/rsReticulum/crates/rns-runtime/Cargo.toml');
    expect(rebuildFunction).toContain('../.rsstack/rsLXMF/crates/lxmf-core/Cargo.toml');
    expect(rebuildFunction).toContain('../.rsstack/rsNomad/crates/nomad-core/Cargo.toml');
    expect(rebuildFunction).toContain('cargo build --features rns-stack,rns-ble,rns-rnode-tcp');
    expect(rebuildFunction).not.toMatch(/['"]\.\.\/rs(?:Reticulum|LXMF|Nomad)\//);
    expect(rebuildFunction).not.toContain('cargo build)');
    expect(rebuildFunction).toContain('CLEAN_SIDECAR_TARGET');
    expect(rebuildFunction).toContain('cargo clean');
    // Clean only after a successful build, and only when opted in.
    const buildIdx = rebuildFunction.indexOf(
      'cargo build --features rns-stack,rns-ble,rns-rnode-tcp',
    );
    const cleanIdx = rebuildFunction.indexOf('cargo clean');
    expect(buildIdx).toBeGreaterThanOrEqual(0);
    expect(cleanIdx).toBeGreaterThan(buildIdx);
    expect(rebuildFunction).toMatch(
      /if \[ "\$\{CLEAN_SIDECAR_TARGET\}" = '1' \]; then[\s\S]*cargo clean/,
    );
  });

  it('defaults CLEAN_SIDECAR_TARGET to 0 (parse-only)', () => {
    const result = runUpdate([], { UPDATE_SH_TEST_HOOK: 'parse-only' });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('CLEAN_SIDECAR_TARGET=0');
  });

  it('opts in via CLEAN_SIDECAR_TARGET=1 (parse-only)', () => {
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'parse-only',
      CLEAN_SIDECAR_TARGET: '1',
    });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('CLEAN_SIDECAR_TARGET=1');
  });

  it('opts in via --clean-target (parse-only)', () => {
    const result = runUpdate(['--clean-target'], { UPDATE_SH_TEST_HOOK: 'parse-only' });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('CLEAN_SIDECAR_TARGET=1');
  });

  it('rejects unknown arguments', () => {
    const result = runUpdate(['--nope']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('unknown argument: --nope');
    expect(result.stderr).toContain('Usage: scripts/update.sh [--clean-target]');
  });

  it('prints Ratspeak upstream catalog (upstream-catalog-only)', () => {
    const result = runUpdate([], { UPDATE_SH_TEST_HOOK: 'upstream-catalog-only' });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).not.toContain('RATSPEAK_STACK_PR_ENTRIES:');
    expect(result.stdout).toContain('RATSPEAK_RELEASE_WATCH_ENTRIES:');
    expect(result.stdout).toContain('ratspeak/rsLXST||rsLXST voice (lxst-telephony)|v0.6.0');
    expect(result.stdout).toContain('ratspeak/lrgp-rs||lrgp-rs games (LRGP)|v0.4.3');
    expect(result.stdout).toContain(
      'ratspeak/Ratspeak|games-parity|Ratspeak client (review Games tab parity)|v2.0.2',
    );
    expect(result.stdout).toContain('ratspeak/LXMFace||');
    expect(result.stdout).toContain('file:js/lxmface.js@d1af21c4f4d1c2250991b7fe02a23898fe054851');
    expect(updateScript).toContain('"${stub}" = \'games-parity\'');
    expect(updateScript).toContain('docs/reticulum-games-parity.md');
    expect(updateScript).toContain('reviewed-ref');
    expect(result.stdout).toContain('RATSPEAK_KNOWN_ORG_REPOS:');
    expect(result.stdout).toContain('  rsReticulum');
    expect(result.stdout).toContain('  rsLXMF');
    expect(result.stdout).toContain('  rsLXST');
    expect(result.stdout).toContain('  lrgp-rs');
    expect(result.stdout).toContain('  ratspeak-agent');
    expect(result.stdout).toContain('  ratspeak-core');
    expect(result.stdout).toContain('MECP_UPSTREAM_WATCH_ENTRIES:');
    expect(result.stdout).toContain('MECP_PR_WATCH_ENTRIES:');
    expect(result.stdout).toContain('file:engine/src@59090c8d1577');
    expect(result.stdout).toContain('file:languages@c69da17cc8c9');
    expect(result.stdout).toContain('file:freetext@75a8e3d81f09');
    expect(result.stdout).not.toContain('xiang-dev-1/MECP|5|M16 medical supply drop|');
    expect(result.stdout).toContain('MESHCOM_UPSTREAM_WATCH_ENTRIES:');
    expect(result.stdout).toContain(
      'icssw-org/MeshCom-Firmware||MeshCom firmware (EXTUDP/BLE/serial wire)|v4.41a.12.20.P',
    );
    expect(result.stdout).toContain('MESHCORE_UPSTREAM_WATCH_ENTRIES:');
    expect(result.stdout).toContain(
      'meshcore-dev/MeshCore||MeshCore companion firmware (wire, CLI, telemetry, boards)|companion-v1.19.0',
    );
    expect(result.stdout).toContain('RNGIT_UPSTREAM_WATCH_ENTRIES:');
    expect(result.stdout).toContain('rettui-dev/rngit-rs||rngit-rs (Git over Reticulum)|v0.5.0');
  });

  it('tracks the latest published rngit-rs release and warns when it is newer', () => {
    const rngitFn = updateScript.match(/check_rngit_upstream\(\) \{([\s\S]*?)^\}/m)?.[1];
    expect(rngitFn).toBeDefined();
    expect(rngitFn).toContain('github_latest_release_summary');
    expect(rngitFn).not.toContain('/tags?');
    const current = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'rngit-release-only',
      RNGIT_TEST_LATEST_RELEASE: 'v0.5.0|2026-12-18|rngit v0.5.0|0',
    });
    expect(current.status).toBe(0);
    expect(current.stdout).toContain('v0.5.0 (2026-12-18; reviewed; current)');
    expect(current.stdout).toContain('HAS_WARNING=0');
    const newer = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'rngit-release-only',
      RNGIT_TEST_LATEST_RELEASE: 'v0.6.0|2026-12-19|new release notes|0',
    });
    expect(newer.status).toBe(0);
    expect(newer.stdout).toContain('v0.6.0 (2026-12-19)');
    expect(newer.stdout).toContain('published release v0.6.0 is newer than reviewed-ref v0.5.0');
    expect(newer.stdout).toContain('HAS_WARNING=1');
    const missing = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'rngit-release-only',
      RNGIT_TEST_LATEST_RELEASE: '',
    });
    expect(missing.status).toBe(0);
    expect(missing.stdout).toContain('could not verify the published release');
    expect(missing.stdout).toContain('HAS_WARNING=1');
  });

  it('warns when the MeshCore release lookup cannot be verified', () => {
    const result = runUpdate([], { UPDATE_SH_TEST_HOOK: 'meshcore-unverified-only' });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('could not verify the published release');
    expect(result.stdout).toContain('HAS_WARNING=1');
  });

  it('warns when the MeshCom release lookup cannot be verified', () => {
    const result = runUpdate([], { UPDATE_SH_TEST_HOOK: 'meshcom-unverified-only' });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('could not verify the published release');
    expect(result.stdout).toContain('WARNING:');
    expect(result.stdout).toContain('HAS_WARNING=1');
  });

  it('warns when a MECP vendored-file lookup cannot be verified', () => {
    const result = runUpdate([], { UPDATE_SH_TEST_HOOK: 'mecp-unverified-only' });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('could not verify');
    expect(result.stdout).toContain('WARNING:');
    expect(result.stdout).toContain('HAS_WARNING=1');
  });

  it('wires check_meshcom_upstream and check_meshcore_upstream after check_mecp_prs', () => {
    expect(updateScript).toContain('check_meshcom_upstream()');
    expect(updateScript).toContain('MESHCOM_UPSTREAM_WATCH_ENTRIES');
    expect(updateScript).toContain('check_meshcore_upstream()');
    expect(updateScript).toContain('MESHCORE_UPSTREAM_WATCH_ENTRIES');
    const mecpPrsCall = updateScript.lastIndexOf('\ncheck_mecp_prs\n');
    const meshcomCall = updateScript.lastIndexOf('\ncheck_meshcom_upstream\n');
    const meshcoreCall = updateScript.lastIndexOf('\ncheck_meshcore_upstream\n');
    expect(mecpPrsCall).toBeGreaterThanOrEqual(0);
    expect(meshcomCall).toBeGreaterThan(mecpPrsCall);
    expect(meshcoreCall).toBeGreaterThan(meshcomCall);
  });

  it('tracks ReplyFile and multi-file attachment overlays in RATSPEAK_PATCH_ENTRIES', () => {
    expect(updateScript).toContain(
      'rsReticulum-reply-file-query-metadata.patch|ratspeak/rsReticulum|26|',
    );
    expect(updateScript).toContain('rsLXMF-file-attachments-list.patch|ratspeak/rsLXMF|7|');
    expect(updateScript).toContain(
      'rsReticulum-rncp-picker-pinned-jail.patch|ratspeak/rsReticulum||',
    );
    expect(updateScript).toContain('rsNomad-picker-pinned-roots.patch|Colorado-Mesh/rsNomad||');
    expect(updateScript).not.toContain('RATSPEAK_STACK_PR_ENTRIES');
    expect(updateScript).not.toContain('check_ratspeak_stack_prs');
    expect(updateScript).not.toContain('ratspeak-stack-ci-pins.env');
  });

  it('wires check_ratspeak_patches before upstream checks', () => {
    expect(updateScript).toContain('check_ratspeak_patches()');
    const patchesCall = updateScript.lastIndexOf('\ncheck_ratspeak_patches\n');
    const upstreamCall = updateScript.lastIndexOf('\ncheck_ratspeak_upstream\n');
    expect(patchesCall).toBeGreaterThanOrEqual(0);
    expect(upstreamCall).toBeGreaterThan(patchesCall);
  });

  it('warns when an open upstream PR has no local overlay patch', () => {
    const work = mkdtempSync(path.join(os.tmpdir(), 'mesh-update-patches-'));
    tempDirs.push(work);
    mkdirSync(path.join(work, 'reticulum-sidecar/patches'), { recursive: true });
    // Intentionally omit tracked overlays so open-PR + missing-patch fires.
    const binDir = path.join(work, 'bin');
    mkdirSync(binDir, { recursive: true });
    const ghPath = path.join(binDir, 'gh');
    writeFileSync(
      ghPath,
      `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" != "api" ]]; then
  echo "unexpected gh args: $*" >&2
  exit 1
fi
path="\${2:-}"
if [[ "$path" == repos/*/pulls/* ]]; then
  printf '%s' '{"state":"open","merged":false}'
  exit 0
fi
echo "unexpected gh api path: $path" >&2
exit 1
`,
      'utf8',
    );
    chmodSync(ghPath, 0o755);
    const result = runUpdate(
      [],
      {
        UPDATE_SH_TEST_HOOK: 'ratspeak-patches-only',
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
      },
      work,
    );
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('HAS_WARNING=1');
    expect(result.stdout).toMatch(
      /ratspeak\/rsReticulum#26 open but rsReticulum-reply-file-query-metadata\.patch missing/,
    );
    expect(result.stdout).toMatch(
      /ratspeak\/rsLXMF#7 open but rsLXMF-file-attachments-list\.patch missing/,
    );
  });

  it('warns when PR state is unknown and a tracked overlay patch is missing', () => {
    const work = mkdtempSync(path.join(os.tmpdir(), 'mesh-update-patches-unknown-'));
    tempDirs.push(work);
    mkdirSync(path.join(work, 'reticulum-sidecar/patches'), { recursive: true });
    // Intentionally omit tracked overlays; fake gh returns non-PR JSON so state=unknown.
    const binDir = path.join(work, 'bin');
    mkdirSync(binDir, { recursive: true });
    const ghPath = path.join(binDir, 'gh');
    writeFileSync(
      ghPath,
      `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" != "api" ]]; then
  echo "unexpected gh args: $*" >&2
  exit 1
fi
# Empty / malformed body → github_pr_state prints unknown.
printf '%s' '{}'
exit 0
`,
      'utf8',
    );
    chmodSync(ghPath, 0o755);
    const result = runUpdate(
      [],
      {
        UPDATE_SH_TEST_HOOK: 'ratspeak-patches-only',
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
      },
      work,
    );
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('HAS_WARNING=1');
    expect(result.stdout).toMatch(
      /rsReticulum-reply-file-query-metadata\.patch missing and could not query ratspeak\/rsReticulum#26/,
    );
    expect(result.stdout).toMatch(
      /rsLXMF-file-attachments-list\.patch missing and could not query ratspeak\/rsLXMF#7/,
    );
  });

  it('wires check_ratspeak_upstream after overlay PR checks', () => {
    expect(updateScript).toContain('check_ratspeak_upstream()');
    expect(updateScript).toContain('RATSPEAK_RELEASE_WATCH_ENTRIES');
    expect(updateScript).toContain('RATSPEAK_KNOWN_ORG_REPOS');
    expect(updateScript).toContain('warn_github_api_rate_limit_once');
    expect(updateScript).toContain('return 2');
    expect(updateScript).toContain('\\u0000-\\u001F\\u007F');
    const patchesCall = updateScript.lastIndexOf('\ncheck_ratspeak_patches\n');
    const upstreamCall = updateScript.lastIndexOf('\ncheck_ratspeak_upstream\n');
    expect(patchesCall).toBeGreaterThanOrEqual(0);
    expect(upstreamCall).toBeGreaterThan(patchesCall);
  });

  it('wires check_mecp_prs after check_mecp_upstream', () => {
    expect(updateScript).toContain('check_mecp_prs()');
    expect(updateScript).toContain('MECP_PR_WATCH_ENTRIES');
    const mecpUpstreamCall = updateScript.lastIndexOf('\ncheck_mecp_upstream\n');
    const mecpPrsCall = updateScript.lastIndexOf('\ncheck_mecp_prs\n');
    expect(mecpUpstreamCall).toBeGreaterThanOrEqual(0);
    expect(mecpPrsCall).toBeGreaterThan(mecpUpstreamCall);
    const mecpPrsFn = updateScript.slice(
      updateScript.indexOf('check_mecp_prs() {'),
      updateScript.indexOf('check_ratspeak_upstream() {'),
    );
    expect(mecpPrsFn).toContain('local change present');
    expect(mecpPrsFn).not.toContain('M16');
  });

  /**
   * Fake `gh api repos/.../pulls/N` for check_mecp_prs.
   * @param {'open' | 'merged' | 'closed' | 'unavailable'} mode
   */
  function prepareMecpPrGhFixture(mode) {
    const work = mkdtempSync(path.join(os.tmpdir(), 'mesh-update-mecp-pr-'));
    tempDirs.push(work);
    const binDir = path.join(work, 'bin');
    mkdirSync(binDir, { recursive: true });
    const ghPath = path.join(binDir, 'gh');
    let body;
    if (mode === 'open') {
      body = '{"state":"open","merged":false}';
    } else if (mode === 'merged') {
      body = '{"state":"closed","merged":true,"merged_at":"2026-09-26T00:00:00Z"}';
    } else if (mode === 'closed') {
      body = '{"state":"closed","merged":false}';
    } else {
      // Empty / malformed → github_pr_state prints unknown (unavailable).
      body = '{}';
    }
    writeFileSync(
      ghPath,
      `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" != "api" ]]; then
  echo "unexpected gh args: $*" >&2
  exit 1
fi
path="\${2:-}"
if [[ "$path" == repos/*/pulls/* ]]; then
  printf '%s' ${JSON.stringify(body)}
  exit 0
fi
echo "unexpected gh api path: $path" >&2
exit 1
`,
      'utf8',
    );
    chmodSync(ghPath, 0o755);
    return { work, binDir };
  }

  it.each([
    {
      mode: /** @type {const} */ ('open'),
      expectedWarning: '0',
      stdoutMatch: /M16 medical supply drop: upstream PR still open/,
    },
    {
      mode: /** @type {const} */ ('merged'),
      expectedWarning: '1',
      stdoutMatch: /mecp-org\/MECP#5 merged — re-vendor languages/,
    },
    {
      mode: /** @type {const} */ ('closed'),
      expectedWarning: '1',
      stdoutMatch: /mecp-org\/MECP#5 closed without merge/,
    },
    {
      mode: /** @type {const} */ ('unavailable'),
      expectedWarning: '0',
      stdoutMatch: /could not query mecp-org\/MECP#5/,
    },
  ])(
    'mecp-prs-only maps $mode to HAS_WARNING=$expectedWarning',
    ({ mode, expectedWarning, stdoutMatch }) => {
      const fixture = prepareMecpPrGhFixture(mode);
      const result = runUpdate([], {
        UPDATE_SH_TEST_HOOK: 'mecp-prs-only',
        PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
      });
      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(result.stdout).toContain(`HAS_WARNING=${expectedWarning}`);
      expect(result.stdout).toMatch(stdoutMatch);
      if (expectedWarning === '0' && mode === 'open') {
        expect(result.stdout).toContain('MECP PR watch complete.');
      }
      if (mode === 'merged') {
        expect(result.stdout).toContain('WARNING:');
        expect(result.stdout).toContain('upstream MERGED');
      }
      if (mode === 'closed') {
        expect(result.stdout).toContain('WARNING:');
        expect(result.stdout).toContain('PR closed (not merged?)');
        expect(result.stdout).toContain('local change present');
      }
    },
  );

  it('wires check_pinned_majors into the warn summary', () => {
    expect(updateScript).toContain('check_pinned_majors()');
    expect(updateScript).toContain('node scripts/check-pinned-majors.mjs');
    const pinnedCall = updateScript.lastIndexOf('\ncheck_pinned_majors\n');
    const patchesCall = updateScript.lastIndexOf('\ncheck_ratspeak_patches\n');
    expect(pinnedCall).toBeGreaterThanOrEqual(0);
    expect(patchesCall).toBeGreaterThan(pinnedCall);
  });

  it.each([
    { exit: 10, expected: '1', label: 'drift' },
    { exit: 0, expected: '0', label: 'clean' },
    { exit: 1, expected: '0', label: 'inconclusive' },
  ])('maps check-pinned-majors $label exit to HAS_WARNING=$expected', ({ exit, expected }) => {
    const fixture = prepareStubNodeFixture(exit);
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'pinned-majors-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain(`HAS_WARNING=${expected}`);
  });

  it('skips the pinned-majors check when node is unavailable', () => {
    // PATH with the shell utilities update.sh needs, but deliberately no `node`.
    const binDir = mkdtempSync(path.join(os.tmpdir(), 'mesh-update-nonode-'));
    tempDirs.push(binDir);
    for (const tool of ['bash', 'printf', 'echo']) {
      const resolved = spawnSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' })
        .stdout?.trim()
        .split('\n')[0];
      if (resolved && resolved.startsWith('/')) {
        symlinkSync(resolved, path.join(binDir, tool));
      }
    }
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'pinned-majors-only',
      PATH: binDir,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('node missing — skip.');
    expect(result.stdout).toContain('HAS_WARNING=0');
  });

  it('wires check_node_engine after pinned majors and before audit-ignore checks', () => {
    expect(updateScript).toContain('check_node_engine()');
    expect(updateScript).toContain('node scripts/check-node-engine.mjs');
    const pinnedCall = updateScript.lastIndexOf('\ncheck_pinned_majors\n');
    const nodeEngineCall = updateScript.lastIndexOf('\ncheck_node_engine\n');
    const auditCall = updateScript.lastIndexOf('\ncheck_audit_ignores\n');
    expect(nodeEngineCall).toBeGreaterThan(pinnedCall);
    expect(nodeEngineCall).toBeLessThan(auditCall);
  });

  it.each([
    { exit: 10, expected: '1', label: 'drift' },
    { exit: 0, expected: '0', label: 'clean' },
    { exit: 1, expected: '0', label: 'inconclusive' },
  ])('maps check-node-engine $label exit to HAS_WARNING=$expected', ({ exit, expected }) => {
    const fixture = prepareStubNodeFixture(exit);
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'node-engine-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain(`HAS_WARNING=${expected}`);
  });

  it('wires check_audit_ignores after the pinned-majors check', () => {
    expect(updateScript).toContain('check_audit_ignores()');
    expect(updateScript).toContain('node scripts/check-audit-ignores.mjs');
    const pinnedCall = updateScript.lastIndexOf('\ncheck_pinned_majors\n');
    const auditCall = updateScript.lastIndexOf('\ncheck_audit_ignores\n');
    const patchesCall = updateScript.lastIndexOf('\ncheck_ratspeak_patches\n');
    expect(auditCall).toBeGreaterThan(pinnedCall);
    expect(patchesCall).toBeGreaterThan(auditCall);
  });

  it('wires check_translation_upstream after the audit-ignores check', () => {
    expect(updateScript).toContain('check_translation_upstream()');
    expect(updateScript).toContain('node scripts/check-translation-upstream.mjs --fail-on-drift');
    const auditCall = updateScript.lastIndexOf('\ncheck_audit_ignores\n');
    const translationCall = updateScript.lastIndexOf('\ncheck_translation_upstream\n');
    const patchesCall = updateScript.lastIndexOf('\ncheck_ratspeak_patches\n');
    expect(translationCall).toBeGreaterThan(auditCall);
    expect(patchesCall).toBeGreaterThan(translationCall);
  });

  it.each([
    { exit: 10, expected: '1', label: 'drift' },
    { exit: 0, expected: '0', label: 'clean' },
    { exit: 1, expected: '0', label: 'inconclusive' },
  ])(
    'maps check-translation-upstream $label exit to HAS_WARNING=$expected',
    ({ exit, expected }) => {
      const fixture = prepareStubNodeFixture(exit);
      const result = runUpdate([], {
        UPDATE_SH_TEST_HOOK: 'translation-upstream-only',
        PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
      });
      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(result.stdout).toContain(`HAS_WARNING=${expected}`);
    },
  );

  it.each([
    { exit: 10, expected: '1', label: 'removable' },
    { exit: 0, expected: '0', label: 'clean' },
    { exit: 1, expected: '0', label: 'inconclusive' },
  ])('maps check-audit-ignores $label exit to HAS_WARNING=$expected', ({ exit, expected }) => {
    const fixture = prepareStubNodeFixture(exit);
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'audit-ignores-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain(`HAS_WARNING=${expected}`);
  });

  it('pins the latest pnpm via corepack before running pnpm update', () => {
    const syncFunction = updateScript.match(/sync_pnpm_version\(\) \{([\s\S]*?)^\}/m)?.[1];
    expect(syncFunction).toBeDefined();
    expect(syncFunction).toContain('corepack use pnpm@latest');
    expect(syncFunction).not.toContain('corepack use pnpm;');
    expect(syncFunction).toContain('COREPACK_ENABLE_DOWNLOAD_PROMPT=0');
    const syncCallIdx = updateScript.lastIndexOf('\nsync_pnpm_version\n');
    const updateIdx = updateScript.lastIndexOf("echo 'Running pnpm update...'");
    expect(updateIdx).toBeGreaterThanOrEqual(0);
    expect(syncCallIdx).toBeGreaterThanOrEqual(0);
    expect(syncCallIdx).toBeLessThan(updateIdx);
  });

  it('syncs Flatpak Electron archives after pnpm prune', () => {
    expect(updateScript).toContain('sync_flatpak_electron()');
    expect(updateScript).toContain('node scripts/sync-flatpak-electron.mjs');
    const pruneIdx = updateScript.lastIndexOf("echo 'Running pnpm prune...'");
    const syncCallIdx = updateScript.lastIndexOf('\nsync_flatpak_electron\n');
    const rustIdx = updateScript.lastIndexOf('\nupdate_rust_toolchain\n');
    expect(pruneIdx).toBeGreaterThanOrEqual(0);
    expect(syncCallIdx).toBeGreaterThan(pruneIdx);
    expect(rustIdx).toBeGreaterThan(syncCallIdx);
  });

  const LXMFACE_REVIEWED_SHA = 'd1af21c4f4d1c2250991b7fe02a23898fe054851';

  /**
   * @param {'release' | 'rate-limit' | 'malformed' | 'empty' | 'missing'} mode
   * @param {{
   *   releases?: Record<string, unknown>
   *   commits?: Record<string, unknown>
   *   compare?: unknown
   *   repoMetaDefault?: unknown
   *   repoMeta?: Record<string, unknown>
   * }} [extra]
   */
  function prepareUpstreamGhFixture(mode, extra = {}) {
    const work = mkdtempSync(path.join(os.tmpdir(), 'mesh-update-upstream-'));
    tempDirs.push(work);
    const binDir = path.join(work, 'bin');
    mkdirSync(binDir, { recursive: true });
    mkdirSync(path.join(work, 'releases'), { recursive: true });
    mkdirSync(path.join(work, 'commits'), { recursive: true });
    mkdirSync(path.join(work, 'repo-meta'), { recursive: true });
    const releasePath = path.join(work, 'release.json');
    const reposPath = path.join(work, 'repos.json');
    const repoMetaDefaultPath = path.join(work, 'repo-meta-default.json');
    writeFileSync(
      repoMetaDefaultPath,
      JSON.stringify(extra.repoMetaDefault ?? { id: 1, full_name: 'fixture/repo' }),
    );
    for (const [repo, payload] of Object.entries(extra.repoMeta ?? {})) {
      writeFileSync(
        path.join(work, 'repo-meta', `${repo.replaceAll('/', '-')}.json`),
        typeof payload === 'string' ? payload : JSON.stringify(payload),
      );
    }
    if (mode === 'release') {
      writeFileSync(
        releasePath,
        JSON.stringify({
          tag_name: 'v9.9.9',
          published_at: '2026-08-01T00:00:00Z',
          body: 'First line\nSecond',
        }),
      );
      writeFileSync(reposPath, '[]');
    } else if (mode === 'rate-limit') {
      writeFileSync(releasePath, JSON.stringify({ message: 'API rate limit exceeded for ...' }));
      writeFileSync(reposPath, JSON.stringify({ message: 'API rate limit exceeded' }));
    } else if (mode === 'malformed') {
      writeFileSync(releasePath, '{not-json');
      writeFileSync(reposPath, '[]');
    } else if (mode === 'empty') {
      writeFileSync(releasePath, '');
      writeFileSync(reposPath, '');
    } else {
      writeFileSync(releasePath, JSON.stringify({ message: 'Not Found' }));
      writeFileSync(reposPath, '[]');
    }
    for (const [repo, payload] of Object.entries(extra.releases ?? {})) {
      writeFileSync(
        path.join(work, 'releases', `${repo.replaceAll('/', '-')}.json`),
        typeof payload === 'string' ? payload : JSON.stringify(payload),
      );
    }
    for (const [repo, payload] of Object.entries(extra.commits ?? {})) {
      writeFileSync(
        path.join(work, 'commits', `${repo.replaceAll('/', '-')}.json`),
        typeof payload === 'string' ? payload : JSON.stringify(payload),
      );
    }
    writeFileSync(path.join(work, 'compare.json'), JSON.stringify(extra.compare ?? { files: [] }));
    const ghPath = path.join(binDir, 'gh');
    writeFileSync(
      ghPath,
      `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" != "api" ]]; then
  echo "unexpected gh args: $*" >&2
  exit 1
fi
path="\${2:-}"
if [[ "$path" =~ ^repos/[^/]+/[^/]+$ ]]; then
  repo="\${path#repos/}"
  slug="\${repo//\\//-}"
  per=${JSON.stringify(path.join(work, 'repo-meta'))}/"\${slug}.json"
  if [[ -f "$per" ]]; then
    cat "$per"
    exit 0
  fi
  cat ${JSON.stringify(repoMetaDefaultPath)}
  exit 0
fi
if [[ "$path" == repos/*/releases/latest ]]; then
  repo="\${path#repos/}"
  repo="\${repo%/releases/latest}"
  slug="\${repo//\\//-}"
  per=${JSON.stringify(path.join(work, 'releases'))}/"\${slug}.json"
  if [[ -f "$per" ]]; then
    cat "$per"
    exit 0
  fi
  cat ${JSON.stringify(releasePath)}
  exit 0
fi
if [[ "$path" == repos/*/commits* ]]; then
  repo="\${path#repos/}"
  repo="\${repo%%/commits*}"
  slug="\${repo//\\//-}"
  per=${JSON.stringify(path.join(work, 'commits'))}/"\${slug}.json"
  if [[ -f "$per" ]]; then
    cat "$per"
    exit 0
  fi
  printf '%s' '[]'
  exit 0
fi
if [[ "$path" == repos/*/compare/* ]]; then
  cat ${JSON.stringify(path.join(work, 'compare.json'))}
  exit 0
fi
if [[ "$path" == orgs/ratspeak/repos* ]]; then
  cat ${JSON.stringify(reposPath)}
  exit 0
fi
printf '%s' '{}'
exit 0
`,
      'utf8',
    );
    chmodSync(ghPath, 0o755);
    return { work, binDir };
  }

  /** Current reviewed-ref pins: no warn_box. */
  function currentBaselineExtra() {
    return {
      releases: {
        'ratspeak/rsLXST': {
          tag_name: 'v0.6.0',
          published_at: '2026-12-16T10:29:21Z',
          body: 'rsLXST v0.6.0',
        },
        'ratspeak/lrgp-rs': {
          tag_name: 'v0.4.3',
          published_at: '2026-12-12T15:07:26Z',
          body: 'lrgp-rs v0.4.3',
        },
        'ratspeak/Ratspeak': {
          tag_name: 'v2.0.2',
          published_at: '2026-12-20T06:10:07Z',
          body: 'Ratspeak v2.0.2.',
        },
      },
      commits: {
        'ratspeak/LXMFace': [{ sha: LXMFACE_REVIEWED_SHA }],
      },
    };
  }

  it('upstream-check-only parses a valid release non-fatally', () => {
    const fixture = prepareUpstreamGhFixture('release');
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'upstream-check-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('v9.9.9');
    expect(result.stdout).toContain('First line');
    expect(result.stdout).not.toContain('GitHub API rate limit:');
  });

  it('upstream-check-only warns on rate-limit without failing', () => {
    const fixture = prepareUpstreamGhFixture('rate-limit');
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'upstream-check-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stderr).toContain('GitHub API rate limit:');
    expect(result.stdout).toContain('HAS_WARNING=1');
  });

  it('upstream-check-only fails closed on malformed repository JSON', () => {
    const fixture = prepareUpstreamGhFixture('malformed');
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'upstream-check-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('could not verify the published release');
    expect(result.stdout).toContain('WARNING:');
    expect(result.stdout).toContain('HAS_WARNING=1');
    expect(result.stdout).not.toContain('reviewed baselines current');
  });

  it('upstream-check-only fails closed on an empty release response', () => {
    const fixture = prepareUpstreamGhFixture('empty');
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'upstream-check-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('could not verify the published release');
    expect(result.stdout).toContain('HAS_WARNING=1');
  });

  it('upstream-check-only warns when a vendored file commit lookup fails', () => {
    const fixture = prepareUpstreamGhFixture('release', {
      ...currentBaselineExtra(),
      commits: { 'ratspeak/LXMFace': '{not-json' },
    });
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'upstream-check-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('could not verify js/lxmface.js changes');
    expect(result.stdout).toContain('WARNING:');
    expect(result.stdout).toContain('HAS_WARNING=1');
  });

  it('upstream-check-only tolerates missing releases', () => {
    const fixture = prepareUpstreamGhFixture('missing');
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'upstream-check-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('no published GitHub release');
    expect(result.stdout).not.toContain('query failed');
    expect(result.stdout).not.toContain('WARNING:');
    expect(result.stdout).toContain('HAS_WARNING=0');
  });

  it('pinned MeshCore/rngit release watches warn when a missing release cannot verify the reviewed pin', () => {
    const fixture = prepareUpstreamGhFixture('missing');
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'pinned-release-empty-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain(
      'MeshCore companion firmware (wire, CLI, telemetry, boards): could not verify the published release (reviewed companion-v1.19.0)',
    );
    expect(result.stdout).toContain(
      'rngit-rs (Git over Reticulum): could not verify the published release (reviewed v0.5.0)',
    );
    expect(result.stdout).toContain('WARNING:');
    expect(result.stdout).toContain('HAS_WARNING=1');
  });

  it('upstream-check-only treats an inaccessible repository as an unverified release', () => {
    const fixture = prepareUpstreamGhFixture('missing', {
      repoMetaDefault: { message: 'Not Found' },
    });
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'upstream-check-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('could not verify the published release');
    expect(result.stdout).toContain('HAS_WARNING=1');
    expect(result.stdout).not.toContain('no published GitHub release');
  });

  it('upstream-check-only stays quiet when published releases match reviewed-ref', () => {
    const fixture = prepareUpstreamGhFixture('release', currentBaselineExtra());
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'upstream-check-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('v2.0.2');
    expect(result.stdout).toContain('reviewed; current');
    expect(result.stdout).toContain('js/lxmface.js @ d1af21c4f4d1 (reviewed; current)');
    expect(result.stdout).toContain('v0.4.3');
    expect(result.stdout).toContain(
      'Ratspeak upstream watch complete (reviewed baselines current; no new-repo warnings).',
    );
    expect(result.stdout).not.toContain('WARNING:');
    expect(result.stdout).not.toContain('Four in a Row');
    expect(result.stdout).not.toContain('query failed');
    expect(result.stdout).toContain('HAS_WARNING=0');
  });

  it('upstream-check-only warns when a published Ratspeak release is newer than the pin', () => {
    const fixture = prepareUpstreamGhFixture('release', {
      ...currentBaselineExtra(),
      releases: {
        ...currentBaselineExtra().releases,
        'ratspeak/Ratspeak': {
          tag_name: 'v9.9.9',
          published_at: '2026-08-01T00:00:00Z',
          body: 'First line\nSecond',
        },
      },
    });
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'upstream-check-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('WARNING:');
    expect(result.stdout).toContain('v2.0.2');
    expect(result.stdout).toContain('v9.9.9');
    expect(result.stdout).toContain('docs/reticulum-games-parity.md');
    expect(result.stdout).not.toContain('Four in a Row');
  });

  it('upstream-check-only hints Four in a Row when the published release body mentions it', () => {
    const fixture = prepareUpstreamGhFixture('release', {
      ...currentBaselineExtra(),
      releases: {
        ...currentBaselineExtra().releases,
        'ratspeak/Ratspeak': {
          tag_name: 'v9.9.9',
          published_at: '2026-08-01T00:00:00Z',
          body: 'Added Four in a Row\nOther notes',
        },
      },
    });
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'upstream-check-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('WARNING:');
    expect(result.stdout).toContain(
      'This published release includes Four in a Row — update Games UI + docs/reticulum-games-parity.md',
    );
  });

  it('upstream-check-only hints Four in a Row when the compare diff mentions it', () => {
    const fixture = prepareUpstreamGhFixture('release', {
      ...currentBaselineExtra(),
      releases: {
        ...currentBaselineExtra().releases,
        'ratspeak/Ratspeak': {
          tag_name: 'v9.9.9',
          published_at: '2026-08-01T00:00:00Z',
          body: 'Protocol refresh only',
        },
      },
      compare: {
        files: [
          {
            filename: 'crates/ratspeak-tauri/src/commands/games.rs',
            patch: '+    "four_in_a_row",',
          },
        ],
      },
    });
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'upstream-check-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain(
      'This published release includes Four in a Row — update Games UI + docs/reticulum-games-parity.md',
    );
  });

  it('upstream-check-only warns when the vendored LXMFace file commit changes', () => {
    const fixture = prepareUpstreamGhFixture('release', {
      ...currentBaselineExtra(),
      commits: {
        'ratspeak/LXMFace': [{ sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }],
      },
    });
    const result = runUpdate([], {
      UPDATE_SH_TEST_HOOK: 'upstream-check-only',
      PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('WARNING:');
    expect(result.stdout).toContain('d1af21c4f4d1');
    expect(result.stdout).toContain('aaaaaaaaaaaa');
    expect(result.stdout).toContain('compare with mesh-client vendored copy');
  });

  it('runs cargo clean after a successful rebuild when CLEAN_SIDECAR_TARGET=1', () => {
    const fixture = prepareRebuildFixture({ buildExit: 0 });
    const result = runUpdate(
      [],
      {
        UPDATE_SH_TEST_HOOK: 'rebuild-only',
        CLEAN_SIDECAR_TARGET: '1',
        PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
      },
      fixture.work,
      fixture.scriptPath,
    );
    expect(result.status, result.stderr || result.stdout).toBe(0);
    const log = readFileSync(fixture.cargoLog, 'utf8');
    expect(log).toContain('build --features rns-stack,rns-ble,rns-rnode-tcp');
    expect(log).toContain('clippy --workspace --all-targets');
    expect(log).toContain('-D dead_code');
    expect(log).toContain('clean');
    expect(log.indexOf('build')).toBeLessThan(log.indexOf('clean'));
  });

  it('skips cargo clean by default after a successful rebuild', () => {
    const fixture = prepareRebuildFixture({ buildExit: 0 });
    const result = runUpdate(
      [],
      {
        UPDATE_SH_TEST_HOOK: 'rebuild-only',
        CLEAN_SIDECAR_TARGET: '0',
        PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
      },
      fixture.work,
      fixture.scriptPath,
    );
    expect(result.status, result.stderr || result.stdout).toBe(0);
    const log = readFileSync(fixture.cargoLog, 'utf8');
    expect(log).toContain('build --features rns-stack,rns-ble,rns-rnode-tcp');
    expect(log).not.toContain('clean');
  });

  it('does not run cargo clean when the overlay clippy gate fails', () => {
    const fixture = prepareRebuildFixture({ buildExit: 0, clippyExit: 1 });
    const result = runUpdate(
      [],
      {
        UPDATE_SH_TEST_HOOK: 'rebuild-only',
        CLEAN_SIDECAR_TARGET: '1',
        PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
      },
      fixture.work,
      fixture.scriptPath,
    );
    expect(result.status).not.toBe(0);
    const log = readFileSync(fixture.cargoLog, 'utf8');
    expect(log).toContain('-D dead_code');
    expect(log).not.toContain('clean');
  });

  it('does not run cargo clean when the rebuild fails', () => {
    const fixture = prepareRebuildFixture({ buildExit: 1 });
    const result = runUpdate(
      [],
      {
        UPDATE_SH_TEST_HOOK: 'rebuild-only',
        CLEAN_SIDECAR_TARGET: '1',
        PATH: `${fixture.binDir}:${process.env.PATH ?? ''}`,
      },
      fixture.work,
      fixture.scriptPath,
    );
    expect(result.status).not.toBe(0);
    const log = readFileSync(fixture.cargoLog, 'utf8');
    expect(log).toContain('build --features rns-stack,rns-ble,rns-rnode-tcp');
    expect(log).not.toContain('clean');
  });
});

/** Stub `node` on PATH that exits with a fixed code, standing in for check-pinned-majors.mjs. */
function prepareStubNodeFixture(exitCode) {
  const binDir = mkdtempSync(path.join(os.tmpdir(), 'mesh-update-node-'));
  tempDirs.push(binDir);
  const nodePath = path.join(binDir, 'node');
  writeFileSync(nodePath, `#!/usr/bin/env bash\nexit ${exitCode}\n`);
  chmodSync(nodePath, 0o755);
  return { binDir };
}

/**
 * Temp layout matching the repo-local .rsstack workspace: mesh-client/reticulum-sidecar +
 * .rsstack/{rsReticulum,rsLXMF,rsNomad,rsLXST,lrgp-rs}.
 * @param {{ buildExit: number, clippyExit?: number }} opts
 */
function prepareRebuildFixture(opts) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mesh-update-root-'));
  tempDirs.push(root);
  const work = path.join(root, 'mesh-client');
  const binDir = mkdtempSync(path.join(os.tmpdir(), 'mesh-update-bin-'));
  tempDirs.push(binDir);
  const cargoLog = path.join(binDir, 'cargo.log');

  writeFileSync(
    path.join(binDir, 'cargo'),
    `#!/usr/bin/env bash
echo "$*" >> ${JSON.stringify(cargoLog)}
if [[ "$*" == build* ]]; then
  exit ${opts.buildExit}
fi
if [[ "$*" == clippy* ]]; then
  exit ${opts.clippyExit ?? 0}
fi
exit 0
`,
    { encoding: 'utf8' },
  );
  chmodSync(path.join(binDir, 'cargo'), 0o755);

  mkdirSync(path.join(work, 'scripts'), { recursive: true });
  writeFileSync(
    path.join(work, 'scripts', 'clone-ratspeak-stack.sh'),
    '#!/usr/bin/env bash\nexit 0\n',
  );
  chmodSync(path.join(work, 'scripts', 'clone-ratspeak-stack.sh'), 0o755);
  writeFileSync(
    path.join(work, 'scripts', 'check-ratspeak-overlays.sh'),
    readFileSync(path.join(repoRoot, 'scripts', 'check-ratspeak-overlays.sh'), 'utf8'),
  );
  const scriptPath = path.join(work, 'scripts', 'update.sh');
  writeFileSync(scriptPath, updateScript);
  chmodSync(scriptPath, 0o755);

  mkdirSync(path.join(work, 'reticulum-sidecar'), { recursive: true });
  writeFileSync(
    path.join(work, 'reticulum-sidecar', 'Cargo.toml'),
    '[package]\nname = "mesh-client-reticulum"\n',
  );
  // Path deps are ../.rsstack/rs* from reticulum-sidecar → repo-local .rsstack workspace.
  for (const rel of [
    'rsReticulum/crates/rns-runtime/Cargo.toml',
    'rsLXMF/crates/lxmf-core/Cargo.toml',
    'rsNomad/crates/nomad-core/Cargo.toml',
    'rsLXST/crates/lxst-telephony/Cargo.toml',
    'lrgp-rs/Cargo.toml',
  ]) {
    const abs = path.join(work, '.rsstack', rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, '[package]\nname = "stub"\n');
  }
  // The overlay gate only lints stacks that are already prepared.
  for (const repo of ['rsReticulum', 'rsLXMF', 'rsNomad']) {
    mkdirSync(path.join(work, '.rsstack', repo, '.git'), { recursive: true });
  }

  return { work, binDir, cargoLog, scriptPath };
}
