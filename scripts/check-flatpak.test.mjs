// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';

import {
  flatpakCiPathFilterViolations,
  flatpakStepRunCopiesImageRuntimes,
  flatpakWorkflowBuilderProvenanceViolations,
  flatpakWorkflowSidecarExecutableContractViolations,
  flatpakWorkflowSmokeContractViolations,
  flatpakWorkflowTestBuildContractViolations,
  manifestCiBuildInfoExportViolations,
  manifestFilesystemPermissionViolations,
  stripRunCommentLines,
  wrapperLaunchContractViolations,
} from './check-flatpak.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('manifestCiBuildInfoExportViolations', () => {
  it('accepts the real Flatpak manifest', () => {
    const doc = yaml.load(
      fs.readFileSync(path.join(ROOT, 'org.coloradomesh.MeshClient.yml'), 'utf8'),
    );
    expect(manifestCiBuildInfoExportViolations(doc, 'manifest')).toEqual([]);
  });

  it('rejects when export lives only in comments / decoy text (not build-commands)', () => {
    const doc = {
      modules: [
        {
          name: 'mesh-client',
          'build-commands': [
            // Unrelated decoy that a raw-text search for MESH_CLIENT_BUILD_INFO might hit
            'echo "see docs: MESH_CLIENT_BUILD_INFO / flatpak/ci-build-info.json"',
            'pnpm run build',
          ],
        },
      ],
    };
    const violations = manifestCiBuildInfoExportViolations(doc, 'fake.yml');
    expect(violations.length).toBeGreaterThan(0);
    expect(violations[0].message).toMatch(/MESH_CLIENT_BUILD_INFO/);
  });

  it('rejects missing mesh-client module', () => {
    expect(manifestCiBuildInfoExportViolations({ modules: [] }, 'fake.yml')).toEqual([
      {
        file: 'fake.yml',
        message: 'manifest must include a mesh-client module',
      },
    ]);
  });
});

describe('flatpakWorkflowTestBuildContractViolations', () => {
  it('accepts the real flatpak workflow', () => {
    const doc = yaml.load(
      fs.readFileSync(path.join(ROOT, '.github/workflows/flatpak.yaml'), 'utf8'),
    );
    expect(flatpakWorkflowTestBuildContractViolations(doc, 'flatpak.yaml')).toEqual([]);
  });

  it('ignores commented-out and unrelated string matches in raw YAML text', () => {
    // Parsed document has no writer/rename/deferred-upload steps — only decoy strings
    // that a raw-text search would falsely accept.
    const doc = {
      'run-name': 'Build Flatpak',
      jobs: {
        flatpak: {
          steps: [
            {
              name: 'decoy',
              run:
                '# write-flatpak-ci-build-info.mjs\n' +
                'echo rename-test-build-artifacts.mjs --flatpak\n' +
                // Commented-out copy must not satisfy the overlayfs writable-layer gate.
                '# cp -a /var/lib/flatpak /var/lib/flatpak.rw\n' +
                '# for d in /var/lib/flatpak; do cp -a "$d" "$d.rw"; done',
            },
            {
              uses: 'flatpak/flatpak-github-actions/flatpak-builder@deadbeef',
              with: {
                // Comment-like decoy key must not satisfy upload-artifact: false
                'upload-artifact-comment': 'false',
              },
            },
          ],
        },
      },
    };
    const violations = flatpakWorkflowTestBuildContractViolations(doc, 'fake.yaml');
    const joined = violations.map((v) => v.message).join('\n');
    expect(joined).toMatch(/Build Flatpak \(no release\)/);
    expect(joined).toMatch(/write-flatpak-ci-build-info/);
    expect(joined).toMatch(/writable layer/);
    expect(joined).toMatch(/upload-artifact: false/);
    expect(joined).toMatch(/rename-test-build-artifacts/);
    expect(joined).toMatch(/arch-suffix the bundle basename/);
    expect(joined).toMatch(/archive: false for direct UI download/);
  });

  it('does not treat a commented-out Flatpak runtime copy as present', () => {
    expect(
      flatpakStepRunCopiesImageRuntimes(
        '# cp -a /var/lib/flatpak /var/lib/flatpak.rw\n# for d in /var/lib/flatpak; do cp -a "$d" "$d.rw"; done',
      ),
    ).toBe(false);
    expect(
      flatpakStepRunCopiesImageRuntimes(
        'set -euo pipefail\nfor d in /var/lib/flatpak "$HOME/.local/share/flatpak"; do\n  cp -a "$d" "$d.rw"\ndone',
      ),
    ).toBe(true);
  });

  it('does not associate an echoed Flatpak path with an unrelated cp -a', () => {
    expect(
      flatpakStepRunCopiesImageRuntimes(
        'echo /var/lib/flatpak is the system install\ncp -a /tmp/unrelated /tmp/out',
      ),
    ).toBe(false);
    expect(flatpakStepRunCopiesImageRuntimes('cp -a /var/lib/flatpak /var/lib/flatpak.rw')).toBe(
      true,
    );
  });

  it('rejects when the overlayfs runtime copy runs after flatpak-builder', () => {
    const doc = yaml.load(
      fs.readFileSync(path.join(ROOT, '.github/workflows/flatpak.yaml'), 'utf8'),
    );
    const steps = doc.jobs.flatpak.steps;
    const copyIdx = steps.findIndex(
      (step) => typeof step.run === 'string' && flatpakStepRunCopiesImageRuntimes(step.run),
    );
    const builderIdx = steps.findIndex(
      (step) => typeof step.uses === 'string' && step.uses.includes('flatpak-builder'),
    );
    expect(copyIdx).toBeGreaterThanOrEqual(0);
    expect(builderIdx).toBeGreaterThan(copyIdx);
    const [copyStep] = steps.splice(copyIdx, 1);
    const builderAfterRemove = steps.findIndex(
      (step) => typeof step.uses === 'string' && step.uses.includes('flatpak-builder'),
    );
    steps.splice(builderAfterRemove + 1, 0, copyStep);
    const joined = flatpakWorkflowTestBuildContractViolations(doc, 'fake.yaml')
      .map((v) => v.message)
      .join('\n');
    expect(joined).toMatch(/before flatpak-builder/);
  });
});

describe('stripRunCommentLines', () => {
  it('drops comment-only lines while keeping commands and inline hashes', () => {
    expect(
      stripRunCommentLines(
        '  # commented out\n  exec sidecar --help\n#no-space-comment\necho keep # inline',
      ),
    ).toBe('  exec sidecar --help\necho keep # inline');
  });
});

describe('flatpakWorkflowSidecarExecutableContractViolations', () => {
  it('accepts the real flatpak workflow', () => {
    const doc = yaml.load(
      fs.readFileSync(path.join(ROOT, '.github/workflows/flatpak.yaml'), 'utf8'),
    );
    expect(flatpakWorkflowSidecarExecutableContractViolations(doc, 'flatpak.yaml')).toEqual([]);
  });

  it('rejects raw binary upload and test -f smoke', () => {
    const doc = {
      jobs: {
        'reticulum-sidecar': {
          steps: [
            {
              run: 'install -Dm755 target/release/mesh-client-reticulum resources/reticulum-sidecar/mesh-client-reticulum',
            },
            {
              uses: 'actions/upload-artifact@v7',
              with: { path: 'resources/reticulum-sidecar/mesh-client-reticulum' },
            },
          ],
        },
        flatpak: {
          steps: [
            {
              run: `flatpak run --command=sh org.coloradomesh.MeshClient -c '
            test -f /app/lib/mesh-client/resources/reticulum-sidecar/mesh-client-reticulum'`,
            },
          ],
        },
      },
    };
    const messages = flatpakWorkflowSidecarExecutableContractViolations(doc, 'fake.yaml').map(
      (v) => v.message,
    );
    expect(messages.join('\n')).toMatch(/tar the sidecar/);
    expect(messages.join('\n')).toMatch(/\.tar artifact/);
    expect(messages.join('\n')).toMatch(/tar -xf/);
    expect(messages.join('\n')).toMatch(/test -x/);
    expect(messages.join('\n')).toMatch(/cargo zigbuild/);
    expect(messages.join('\n')).toMatch(/assert the staged ELF glibc floor/);
    expect(messages.join('\n')).toMatch(/execute the bundled sidecar/);
  });

  it('rejects a plain cargo build that would link the runner glibc (GLIBC_2.43 regression)', () => {
    const doc = {
      jobs: {
        'reticulum-sidecar': {
          steps: [
            {
              run: 'cargo build --release --target x86_64-unknown-linux-gnu --features rns-stack',
            },
            {
              run: 'tar -cf mesh-client-reticulum-x86_64.tar -C resources/reticulum-sidecar mesh-client-reticulum',
            },
            {
              uses: 'actions/upload-artifact@v7',
              with: { path: 'mesh-client-reticulum-x86_64.tar' },
            },
          ],
        },
        flatpak: {
          steps: [
            {
              run: `tar -xf sidecar.tar -C resources/reticulum-sidecar
flatpak run --command=sh org.coloradomesh.MeshClient -c '
test -x /app/lib/mesh-client/resources/reticulum-sidecar/mesh-client-reticulum
/app/lib/mesh-client/resources/reticulum-sidecar/mesh-client-reticulum --help >/dev/null'`,
            },
          ],
        },
      },
    };
    const messages = flatpakWorkflowSidecarExecutableContractViolations(doc, 'fake.yaml').map(
      (v) => v.message,
    );
    expect(messages.join('\n')).toMatch(/cargo zigbuild/);
    expect(messages.join('\n')).toMatch(/assert the staged ELF glibc floor/);
  });

  it('rejects a smoke whose only sidecar execution is commented out', () => {
    const doc = {
      jobs: {
        'reticulum-sidecar': {
          steps: [
            {
              run: `zig_target="$(node scripts/check-reticulum-sidecar-glibc.mjs --zig-target x86_64-unknown-linux-gnu)"
cargo zigbuild --release --target "\${zig_target}" --features rns-stack
install -Dm755 target/x86_64-unknown-linux-gnu/release/mesh-client-reticulum resources/reticulum-sidecar/mesh-client-reticulum
tar -cf mesh-client-reticulum-x86_64.tar -C resources/reticulum-sidecar mesh-client-reticulum`,
            },
            {
              run: 'node scripts/check-reticulum-sidecar-glibc.mjs resources/reticulum-sidecar/mesh-client-reticulum',
            },
            {
              uses: 'actions/upload-artifact@v7',
              with: { path: 'mesh-client-reticulum-x86_64.tar' },
            },
          ],
        },
        flatpak: {
          steps: [
            {
              run: `tar -xf sidecar.tar -C resources/reticulum-sidecar
flatpak run --command=sh org.coloradomesh.MeshClient -c '
test -x /app/lib/mesh-client/resources/reticulum-sidecar/mesh-client-reticulum
# /app/lib/mesh-client/resources/reticulum-sidecar/mesh-client-reticulum --help >/dev/null'`,
            },
          ],
        },
      },
    };
    const messages = flatpakWorkflowSidecarExecutableContractViolations(doc, 'fake.yaml').map(
      (v) => v.message,
    );
    expect(messages).toEqual([
      'flatpak smoke must execute the bundled sidecar (--help) inside the sandbox so dynamic-linker/glibc failures fail the build',
    ]);
  });
});

describe('flatpakWorkflowBuilderProvenanceViolations', () => {
  function realWorkflow() {
    return yaml.load(fs.readFileSync(path.join(ROOT, '.github/workflows/flatpak.yaml'), 'utf8'));
  }

  it('accepts the pinned, signed, fail-closed real workflow', () => {
    expect(flatpakWorkflowBuilderProvenanceViolations(realWorkflow(), 'flatpak.yaml')).toEqual([]);
  });

  it.each([
    ['tag-only image', 'ghcr.io/flathub-infra/flatpak-github-actions:freedesktop-26.08'],
    [
      'attacker-selected digest',
      `ghcr.io/flathub-infra/flatpak-github-actions:freedesktop-26.08@sha256:${'b'.repeat(64)}`,
    ],
    ['dynamic expression', '${{ env.ATTACKER_IMAGE }}'],
    [
      'single-architecture manifest',
      `ghcr.io/flathub-infra/flatpak-github-actions:freedesktop-26.08@sha256:${'9'.repeat(64)}`,
    ],
  ])('rejects %s for the privileged builder', (_label, image) => {
    const doc = realWorkflow();
    doc.jobs.flatpak.container.image = image;
    const messages = flatpakWorkflowBuilderProvenanceViolations(doc, 'fake.yaml').map(
      (violation) => violation.message,
    );
    expect(messages.join('\n')).toMatch(/reviewed OCI index/);
  });

  it('rejects a mutable or decoy attestation action', () => {
    const doc = realWorkflow();
    const actionStep = doc.jobs.publish.steps.find((step) => step.id === 'flatpak_attestation');
    actionStep.uses = 'actions/attest@v4';
    actionStep.run =
      '# actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6\n' +
      'echo gh attestation verify --deny-self-hosted-runners';
    const messages = flatpakWorkflowBuilderProvenanceViolations(doc, 'fake.yaml').map(
      (violation) => violation.message,
    );
    expect(messages.join('\n')).toMatch(/sign both Flatpaks/);
  });

  it('rejects missing verification and upload of the signed bundle', () => {
    const doc = realWorkflow();
    doc.jobs.publish.steps = doc.jobs.publish.steps.filter(
      (step) =>
        step.name !== 'Verify signed Flatpak provenance and bundle digests' &&
        step.name !== 'Attach Flatpak to draft release',
    );
    const messages = flatpakWorkflowBuilderProvenanceViolations(doc, 'fake.yaml').map(
      (violation) => violation.message,
    );
    expect(messages.join('\n')).toMatch(/verify signer, source, predicate/);
    expect(messages.join('\n')).toMatch(/attach verified Flatpaks/);
  });

  it('rejects release upload before provenance verification', () => {
    const doc = realWorkflow();
    const steps = doc.jobs.publish.steps;
    const verifyIndex = steps.findIndex(
      (step) => step.name === 'Verify signed Flatpak provenance and bundle digests',
    );
    const uploadIndex = steps.findIndex((step) => step.name === 'Attach Flatpak to draft release');
    [steps[verifyIndex], steps[uploadIndex]] = [steps[uploadIndex], steps[verifyIndex]];
    const messages = flatpakWorkflowBuilderProvenanceViolations(doc, 'fake.yaml').map(
      (violation) => violation.message,
    );
    expect(messages.join('\n')).toMatch(/predicate, sign, verify, then release upload/);
  });
});

describe('flatpakCiPathFilterViolations', () => {
  function realCiWorkflow() {
    return yaml.load(fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yaml'), 'utf8'));
  }

  it('accepts the real CI path filter', () => {
    expect(flatpakCiPathFilterViolations(realCiWorkflow(), 'ci.yaml')).toEqual([]);
  });

  it.each([
    '.github/workflows/flatpak.yaml',
    'scripts/flatpak-builder-provenance*.mjs',
    'scripts/run-act.mjs',
  ])('rejects omission of %s', (requiredPath) => {
    const doc = realCiWorkflow();
    const filter = doc.jobs.changes.steps.find((step) => step.id === 'filter');
    const parsed = yaml.load(filter.with.filters);
    parsed.flatpak = parsed.flatpak.filter((entry) => entry !== requiredPath);
    filter.with.filters = yaml.dump(parsed);
    const messages = flatpakCiPathFilterViolations(doc, 'ci.yaml').map(
      (violation) => violation.message,
    );
    expect(messages.join('\n')).toContain(requiredPath);
  });

  it('rejects a Flatpak policy scanner gated by its own path filter', () => {
    const doc = realCiWorkflow();
    const scanner = doc.jobs['policy-scanners'].steps.find(
      (step) => typeof step.run === 'string' && step.run.includes('pnpm run check:flatpak'),
    );
    scanner.if = "needs.changes.outputs.flatpak == 'true'";
    expect(flatpakCiPathFilterViolations(doc, 'ci.yaml')).toContainEqual({
      file: 'ci.yaml',
      message: 'policy-scanners must run check:flatpak unconditionally',
    });
  });

  it('rejects removal of the always-on Flatpak policy scanner', () => {
    const doc = realCiWorkflow();
    const scanner = doc.jobs['policy-scanners'].steps.find(
      (step) => typeof step.run === 'string' && step.run.includes('pnpm run check:flatpak'),
    );
    scanner.run = scanner.run
      .split('\n')
      .filter((line) => line.trim() !== 'pnpm run check:flatpak')
      .join('\n');
    expect(flatpakCiPathFilterViolations(doc, 'ci.yaml')).toContainEqual({
      file: 'ci.yaml',
      message: 'policy-scanners must run check:flatpak unconditionally',
    });
  });
});

describe('manifest Reticulum sidecar executable bit', () => {
  it('requires chmod 755 after resources copy in the real manifest', () => {
    const manifest = fs.readFileSync(path.join(ROOT, 'org.coloradomesh.MeshClient.yml'), 'utf8');
    expect(manifest).toContain(
      'chmod 755 /app/lib/mesh-client/resources/reticulum-sidecar/mesh-client-reticulum',
    );
  });
});

describe('Electron archive sources', () => {
  it('keep strip-components: 0 in the real manifest', () => {
    const manifest = fs.readFileSync(path.join(ROOT, 'org.coloradomesh.MeshClient.yml'), 'utf8');
    const blocks = manifest
      .split(/^\s*- type: archive\s*$/m)
      .filter((block) => /electron-v[\d.]+-linux-(?:x64|arm64)\.zip/.test(block));

    expect(blocks).toHaveLength(2);
    for (const block of blocks) {
      // strip-components:1 (the flatpak-builder default) flattens locales/ and
      // resources/ into dest, and Electron then exits 1 with no output.
      expect(block).toMatch(/strip-components:\s*0\b/);
    }
  });
});

describe('Flatpak host filesystem permissions', () => {
  it('keeps the real manifest off the full host home with scoped Reticulum config access', () => {
    const manifest = fs.readFileSync(path.join(ROOT, 'org.coloradomesh.MeshClient.yml'), 'utf8');
    expect(manifestFilesystemPermissionViolations(manifest, 'manifest')).toEqual([]);
  });

  it('rejects --filesystem=home and missing portal/scoped grants', () => {
    const messages = manifestFilesystemPermissionViolations(
      'finish-args:\n  - --filesystem=home\n',
      'manifest',
    )
      .map((v) => v.message)
      .join('\n');
    expect(messages).toMatch(/must not grant broad host access/);
    expect(messages).toMatch(/--filesystem=~\/\.reticulum:ro/);
    expect(messages).toMatch(/GTK_USE_PORTAL=1/);
  });

  it('passes check-flatpak against the real manifest and lockfile', () => {
    const result = spawnSync(process.execPath, ['scripts/check-flatpak.mjs'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(result.status, result.stderr).toBe(0);
  });
});

describe('Flatpak wrapper exit code propagation & smoke test fail-closed', () => {
  it('propagates non-sandbox crash exit codes and cleans up mktemp logs', () => {
    if (process.platform === 'win32') return;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-flatpak-wrapper-'));
    try {
      const appRoot = path.join(tmp, 'app-root');
      fs.mkdirSync(path.join(appRoot, 'electron'), { recursive: true });
      fs.mkdirSync(path.join(appRoot, 'dist-electron', 'main'), { recursive: true });
      fs.writeFileSync(path.join(appRoot, 'electron', 'electron'), '#!/bin/sh\nexit 0\n');
      fs.writeFileSync(path.join(appRoot, 'dist-electron', 'main', 'index.js'), '');
      fs.writeFileSync(path.join(appRoot, 'package.json'), '{}');

      const binDir = path.join(tmp, 'bin');
      fs.mkdirSync(binDir, { recursive: true });
      // Pin the uid the wrapper probes so the suite behaves the same for root and non-root
      // developers/CI runners; STUB_UID=0 exercises the root-refusal branch.
      fs.writeFileSync(path.join(binDir, 'id'), '#!/bin/sh\necho "${STUB_UID:-1000}"\n', {
        mode: 0o755,
      });
      const stubPath = path.join(binDir, 'zypak-wrapper');
      fs.writeFileSync(
        stubPath,
        [
          '#!/bin/sh',
          'case "$*" in',
          '  *--no-sandbox*)',
          '    echo "retried-no-sandbox" >&2',
          '    exit "${STUB_RETRY_EXIT:-0}"',
          '    ;;',
          'esac',
          'if [ -n "${STUB_STDERR:-}" ]; then echo "$STUB_STDERR" >&2; fi',
          'exit "${STUB_EXIT:-0}"',
        ].join('\n'),
        { mode: 0o755 },
      );

      const wrapperSrc = fs
        .readFileSync(path.join(ROOT, 'flatpak', 'mesh-client-wrapper.sh'), 'utf8')
        .replace('APP_ROOT=/app/lib/mesh-client', `APP_ROOT=${JSON.stringify(appRoot)}`);
      const testWrapper = path.join(tmp, 'wrapper.sh');
      fs.writeFileSync(testWrapper, wrapperSrc, { mode: 0o755 });

      const xdgRuntime = path.join(tmp, 'xdg');
      const baseEnv = {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
        XDG_RUNTIME_DIR: xdgRuntime,
        FLATPAK_ID: 'org.coloradomesh.MeshClient',
        MESH_CLIENT_DISABLE_GPU: '0',
        MESH_CLIENT_NO_SANDBOX: '0',
      };

      // Non-sandbox fatal crash (exit 42) must propagate 42 (not 0).
      const crash = spawnSync('/bin/sh', [testWrapper], {
        env: { ...baseEnv, STUB_EXIT: '42', STUB_STDERR: 'fatal electron crash' },
        encoding: 'utf8',
      });
      expect(crash.status).toBe(42);
      expect(crash.stderr).toContain('fatal electron crash');

      // Sandbox failure must retry once with --no-sandbox and propagate retry exit code.
      const retry = spawnSync('/bin/sh', [testWrapper], {
        env: {
          ...baseEnv,
          STUB_EXIT: '1',
          STUB_STDERR: 'No usable sandbox!',
          STUB_RETRY_EXIT: '7',
        },
        encoding: 'utf8',
      });
      expect(retry.status).toBe(7);
      expect(retry.stderr).toContain('retried-no-sandbox');

      // Root-run fatal (SIGTRAP 133) must NOT be retried with --no-sandbox: a root launch
      // has to opt in explicitly (security review), so the crash is propagated as-is.
      const rootCrash = spawnSync('/bin/sh', [testWrapper], {
        env: {
          ...baseEnv,
          STUB_EXIT: '133',
          STUB_STDERR:
            '[1210/055520.506096:FATAL:electron_main_delegate.cc:224] Running as root without --no-sandbox is not supported.',
          STUB_RETRY_EXIT: '0',
        },
        encoding: 'utf8',
      });
      expect(rootCrash.status).toBe(133);
      expect(rootCrash.stderr).not.toContain('retried-no-sandbox');

      // uid 0 without the explicit opt-in must be refused, not launched unsandboxed.
      const rootRefused = spawnSync('/bin/sh', [testWrapper], {
        env: { ...baseEnv, STUB_UID: '0' },
        encoding: 'utf8',
      });
      expect(rootRefused.status).toBe(1);
      expect(rootRefused.stderr).toContain('running as root');
      expect(rootRefused.stderr).toContain('MESH_CLIENT_NO_SANDBOX=1');

      // The documented opt-in still launches for containers (outer sandbox only).
      const rootOptIn = spawnSync('/bin/sh', [testWrapper], {
        env: { ...baseEnv, STUB_UID: '0', MESH_CLIENT_NO_SANDBOX: '1', STUB_RETRY_EXIT: '0' },
        encoding: 'utf8',
      });
      expect(rootOptIn.status).toBe(0);
      expect(rootOptIn.stderr).toContain('retried-no-sandbox');

      // No leftover sandbox log temp files under $TMPDIR.
      const appTmpDir = path.join(xdgRuntime, 'app', 'org.coloradomesh.MeshClient');
      const leftovers = fs.existsSync(appTmpDir) ? fs.readdirSync(appTmpDir) : [];
      expect(leftovers).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('refuses to let the wrapper silently drop the root sandbox', () => {
    const src = fs.readFileSync(path.join(ROOT, 'flatpak', 'mesh-client-wrapper.sh'), 'utf8');
    expect(wrapperLaunchContractViolations(src, 'wrapper.sh')).toEqual([]);

    const autoSandbox = src.replace(
      'electron_args=--disable-setuid-sandbox',
      'electron_args=--disable-setuid-sandbox\nif [ "$(id -u)" = "0" ]; then\n  electron_args="${electron_args} --no-sandbox"\nfi',
    );
    expect(
      wrapperLaunchContractViolations(autoSandbox, 'wrapper.sh')
        .map((v) => v.message)
        .join('\n'),
    ).toMatch(/must not auto-add --no-sandbox/);

    const autoRetry = src.replace(
      "grep -q 'No usable sandbox!'",
      "grep -Eq 'No usable sandbox!|Running as root without --no-sandbox'",
    );
    expect(
      wrapperLaunchContractViolations(autoRetry, 'wrapper.sh')
        .map((v) => v.message)
        .join('\n'),
    ).toMatch(/must not auto-retry a root launch/);
  });

  it('delegates the smoke verdict to the tested module and never exits 0 inline', () => {
    const doc = yaml.load(
      fs.readFileSync(path.join(ROOT, '.github/workflows/flatpak.yaml'), 'utf8'),
    );
    expect(flatpakWorkflowSmokeContractViolations(doc, 'flatpak.yaml')).toEqual([]);

    const smokeStep = doc.jobs.flatpak.steps.find(
      (step) => step.name === 'Smoke test Flatpak install',
    );
    expect(smokeStep?.run).toContain('node scripts/flatpak-smoke-verdict.mjs');
    expect(smokeStep?.run).toContain('--exit-code');
    expect(smokeStep?.run).toContain('--env=MESH_CLIENT_NO_SANDBOX=1');
    expect(smokeStep?.run).not.toContain('-lt 200');
  });

  it('rejects a smoke that launches the root container without the explicit sandbox opt-in', () => {
    const doc = yaml.load(
      fs.readFileSync(path.join(ROOT, '.github/workflows/flatpak.yaml'), 'utf8'),
    );
    const smokeStep = doc.jobs.flatpak.steps.find(
      (step) => step.name === 'Smoke test Flatpak install',
    );
    smokeStep.run = smokeStep.run.replace('--env=MESH_CLIENT_NO_SANDBOX=1', '');
    const messages = flatpakWorkflowSmokeContractViolations(doc, 'flatpak.yaml').map(
      (v) => v.message,
    );
    expect(messages.join('\n')).toMatch(/--env=MESH_CLIENT_NO_SANDBOX=1/);
  });

  it('rejects an inline fail-open smoke rule', () => {
    const doc = {
      jobs: {
        flatpak: {
          steps: [
            {
              name: 'Smoke test Flatpak install',
              run: `set +e
out=$(dbus-run-session xvfb-run -a timeout 20s flatpak run --branch=stable org.coloradomesh.MeshClient 2>&1)
code=$?
set -e
if [ "$code" -eq 124 ]; then
  exit 0
fi
if [ "$code" -eq 1 ] && [ "$(printf '%s' "$out" | wc -c)" -lt 200 ]; then
  exit 1
fi`,
            },
          ],
        },
      },
    };
    const messages = flatpakWorkflowSmokeContractViolations(doc, 'fake.yaml').map((v) => v.message);
    expect(messages.join('\n')).toMatch(/flatpak-smoke-verdict\.mjs/);
    expect(messages.join('\n')).toMatch(/--exit-code/);
    expect(messages.join('\n')).toMatch(/-lt 200/);
    expect(messages.join('\n')).toMatch(/must not exit 0 inline/);
  });
});
