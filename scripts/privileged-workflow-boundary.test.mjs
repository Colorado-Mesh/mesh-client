// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from 'node:fs';

import * as yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';

const read = (path) => readFileSync(path, 'utf8');
const loadWorkflow = (name) => yaml.load(read(`.github/workflows/${name}.yaml`));

describe('privileged workflow boundaries', () => {
  it('keeps arbitrary-ref binary builds unconditionally unsigned', () => {
    const source = read('.github/workflows/build.yaml');
    expect(source).not.toMatch(/secrets\.(?:APPLE_|CSC_)/);
    expect(source).toContain("CSC_IDENTITY_AUTO_DISCOVERY: 'false'");
    expect(loadWorkflow('build').jobs.build.permissions).toEqual({ contents: 'read' });
  });

  it('runs official releases only for protected tags and protected jobs', () => {
    const workflow = loadWorkflow('release');
    const source = read('.github/workflows/release.yaml');
    expect(workflow.on.workflow_dispatch).toBeUndefined();
    expect(workflow.on.push.tags).toEqual(['v*']);
    expect(source).toContain('^refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+$');
    expect(source).toContain('RELEASE_REF_PROTECTED: ${{ github.ref_protected }}');
    expect(source).toContain('[ "${RELEASE_REF_PROTECTED}" != \'true\' ]');
    expect(source).not.toContain('RELEASE_PUSH_TOKEN');
    for (const job of [
      'prepare-github-release',
      'release',
      'finalize-github-release',
      'packaging-smoke',
    ]) {
      expect(workflow.jobs[job].environment, job).toBe('release');
    }
    for (const jobName of ['resolve-release-matrix', 'release', 'sidecars']) {
      const job = workflow.jobs[jobName];
      const needs = Array.isArray(job.needs) ? job.needs : [job.needs];
      expect(needs, jobName).toEqual(
        expect.arrayContaining(['authorize-release', 'prepare-github-release']),
      );
      const condition = String(job.if);
      expect(condition, jobName).toContain("needs.authorize-release.result == 'success'");
      expect(condition, jobName).toContain("needs.prepare-github-release.result == 'success'");
      expect(condition, jobName).not.toContain('!cancelled()');
      expect(condition, jobName).not.toContain("!= 'failure'");
    }
  });

  it('isolates update manifest signing behind its own protected post-smoke environment', () => {
    const workflow = loadWorkflow('release');
    const source = read('.github/workflows/release.yaml');
    const signing = workflow.jobs['sign-update-manifest'];
    expect(signing.environment).toBe('release-manifest');
    expect(signing.permissions).toEqual({ actions: 'read', contents: 'write' });
    const signingCheckout = signing.steps.find((step) =>
      step.uses?.startsWith('actions/checkout@'),
    );
    expect(signingCheckout.with['persist-credentials']).toBe(false);
    expect(signing.needs).toEqual(
      expect.arrayContaining([
        'release',
        'prepare-github-release',
        'finalize-github-release',
        'packaging-smoke',
      ]),
    );
    expect(String(signing.if)).toContain("needs.packaging-smoke.result == 'success'");
    expect(
      signing.steps.some(
        (step) =>
          step.uses?.startsWith('actions/download-artifact@') &&
          step.with?.pattern === 'mesh-client-smoke-digests-*',
      ),
    ).toBe(true);
    const smoke = workflow.jobs['packaging-smoke'];
    expect(smoke.steps.some((step) => step.run?.includes('write-smoke-artifact-digests.mjs'))).toBe(
      true,
    );
    expect(
      smoke.steps.some(
        (step) =>
          step.uses?.startsWith('actions/upload-artifact@') &&
          step.with?.name === 'mesh-client-smoke-digests-${{ matrix.os }}-${{ github.sha }}',
      ),
    ).toBe(true);

    const signingStart = source.indexOf('  sign-update-manifest:');
    expect(signingStart).toBeGreaterThan(-1);
    expect(source.slice(0, signingStart)).not.toContain('UPDATE_MANIFEST_SIGNING_KEY');
    expect(source.slice(signingStart)).toContain('secrets.UPDATE_MANIFEST_SIGNING_KEY');
    expect(
      signing.steps.some((step) => step.run?.includes('scripts/publish-update-manifest.mjs')),
    ).toBe(true);
    expect(read('.github/workflows/build.yaml')).not.toContain('UPDATE_MANIFEST_SIGNING_KEY');
  });

  it('isolates GitHub build provenance to a protected post-smoke job', () => {
    const workflow = loadWorkflow('release');
    const source = read('.github/workflows/release.yaml');
    const attest = workflow.jobs['attest-release-assets'];
    expect(attest).toBeTruthy();
    expect(attest.environment).toBe('release');
    expect(attest.permissions).toEqual({
      'artifact-metadata': 'write',
      attestations: 'write',
      contents: 'write',
      'id-token': 'write',
    });
    expect(attest.needs).toEqual(
      expect.arrayContaining([
        'release',
        'prepare-github-release',
        'finalize-github-release',
        'packaging-smoke',
      ]),
    );
    expect(String(attest.if)).toContain("needs.packaging-smoke.result == 'success'");
    const steps = attest.steps;
    const checkout = steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout.with['persist-credentials']).toBe(false);
    expect(
      steps.some(
        (step) =>
          step.uses?.startsWith('actions/download-artifact@') &&
          step.with?.pattern === 'mesh-client-smoke-digests-*',
      ),
    ).toBe(true);
    expect(
      steps.some(
        (step) =>
          step.uses === 'actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6' &&
          step.with?.['subject-path'] === 'release-attestation/files/*',
      ),
    ).toBe(true);
    expect(steps.some((step) => step.run?.includes('release-provenance.mjs prepare'))).toBe(true);
    expect(steps.some((step) => step.run?.includes('release-provenance.mjs verify'))).toBe(true);
    expect(steps.some((step) => step.run?.includes('ci-upload-release-assets.mjs'))).toBe(true);
    expect(workflow.jobs.release.permissions).not.toHaveProperty('id-token');
    expect(workflow.jobs.release.permissions).not.toHaveProperty('attestations');
    expect(workflow.jobs['sign-update-manifest'].permissions).not.toHaveProperty('id-token');
    expect(workflow.jobs['sign-update-manifest'].permissions).not.toHaveProperty('attestations');
    expect(read('.github/workflows/build.yaml')).not.toContain('actions/attest');
    expect(source.match(/id-token: write/g)).toHaveLength(1);
    expect(source.match(/attestations: write/g)).toHaveLength(1);
    expect(source.match(/artifact-metadata: write/g)).toHaveLength(1);
  });

  it('binds release cutting to its trusted main environment', () => {
    const cut = loadWorkflow('cut-release');
    expect(cut.jobs.release.if).toBe("github.ref == 'refs/heads/main'");
    expect(cut.jobs.release.environment).toBe('release-cut');
    expect(read('.github/workflows/cut-release.yaml')).not.toContain('secrets.RELEASE_PUSH_TOKEN');
  });

  it('publishes docs with masked basic auth scoped to the deploy step', () => {
    const source = read('.github/workflows/docs.yml');
    const workflow = yaml.load(source);
    const deployCheckout = workflow.jobs.deploy.steps.find((step) =>
      step.uses?.startsWith('actions/checkout@'),
    );
    expect(deployCheckout.with['persist-credentials']).toBe(false);
    const publish = workflow.jobs.deploy.steps.find((step) => step.name === 'Publish docs');
    expect(publish.env).toEqual({ GH_TOKEN: '${{ secrets.GITHUB_TOKEN }}' });
    expect(publish.run).toContain(
      'header="AUTHORIZATION: basic $(printf \'x-access-token:%s\' "$GH_TOKEN" | base64 -w0)"',
    );
    expect(publish.run).toContain('echo "::add-mask::${header}"');
    expect(publish.run).toContain('export GIT_CONFIG_COUNT=1');
    expect(publish.run).toContain("export GIT_CONFIG_KEY_0='http.https://github.com/.extraheader'");
    expect(publish.run).toContain('export GIT_CONFIG_VALUE_0="$header"');
    expect(publish.run).toContain('mkdocs gh-deploy --force');
    expect(source).not.toContain('AUTHORIZATION: bearer');
    for (const job of [workflow.jobs.build, workflow.jobs.deploy]) {
      for (const step of job.steps) {
        if (step === publish) continue;
        expect(step.env ?? {}).not.toHaveProperty('GH_TOKEN');
        expect(JSON.stringify(step.env ?? {})).not.toContain('secrets.GITHUB_TOKEN');
      }
    }
  });

  it('uses a current CPython for the hash-locked docs requirements', () => {
    // pyyaml==6.0.4 ships cp315 wheels, so unpinned 3.x is safe with --only-binary=:all:.
    const workflow = yaml.load(read('.github/workflows/docs.yml'));
    for (const job of [workflow.jobs.build, workflow.jobs.deploy]) {
      const setupPython = job.steps.find((step) => step.uses?.startsWith('actions/setup-python@'));
      expect(setupPython.with['python-version']).toBe('3.x');
    }
  });

  it('keeps license maintenance separate from release authority', () => {
    const licenses = loadWorkflow('third-party-licenses');
    const source = read('.github/workflows/third-party-licenses.yaml');
    expect(licenses.on.workflow_dispatch).toBeUndefined();
    expect(licenses.on.push.branches).toEqual(['main']);
    expect(licenses.jobs.update.environment).toBe('license-automation');
    expect(licenses.permissions).toEqual({ contents: 'read' });
    expect(licenses.jobs.update.permissions).toEqual({
      contents: 'write',
      'pull-requests': 'write',
    });
    const stepNames = licenses.jobs.update.steps.map((step) => step.name);
    expect(stepNames).toContain(
      'Clone Ratspeak stack (rsReticulum, rsLXMF, rsNomad, rsLXST, lrgp-rs)',
    );
    expect(stepNames).toContain('Refuse Rust-section stub');
    expect(source).toContain('dtolnay/rust-toolchain@29eef336d9b2848a0b548edc03f92a220660cdb8');
    const createPr = licenses.jobs.update.steps.find((step) => step.name === 'Create pull request');
    expect(createPr.with.token).toBe('${{ secrets.LICENSE_PR_TOKEN }}');
    expect(createPr.with.signoff).toBe(true);
    expect(createPr.with['add-paths'].trim()).toBe('docs/third-party-licenses.md');
    expect(stepNames).toContain('Require LICENSE_PR_TOKEN for unattended merge');
    expect(stepNames).toContain('Admin-merge license documentation PR');
    expect(source).toContain('gh pr merge');
    expect(source).toContain('--admin');
    expect(source).toContain('--match-head-commit');
    expect(source).toContain('steps.cpr.outputs.pull-request-head-sha');
    // Merge queue rejects `gh pr merge --delete-branch`; delete the ref separately.
    expect(source).not.toMatch(/gh pr merge[\s\S]*--delete-branch/);
    expect(source).toMatch(
      /gh api -X DELETE "repos\/\$\{GITHUB_REPOSITORY\}\/git\/refs\/heads\/\$\{PR_BRANCH\}"/,
    );
    expect(source).not.toMatch(
      /RELEASE_(?:PUSH|CUT)_TOKEN|environment: release|refs\/tags|pnpm run release|gh release/,
    );
    expect(source).not.toContain('github.token');
  });

  it('auto-repairs on publish and keeps dispatch behind release-repair', () => {
    const workflow = loadWorkflow('repair-published-release-tag');
    const source = read('.github/workflows/repair-published-release-tag.yaml');
    expect(workflow.on.release.types).toEqual(['published']);
    expect(workflow.on.workflow_dispatch.inputs.release_tag.required).toBe(true);
    expect(workflow.jobs['repair-on-publish'].if).toBe("github.event_name == 'release'");
    expect(workflow.jobs['repair-on-publish'].environment).toBeUndefined();
    expect(workflow.jobs['repair-on-publish'].steps[0].with).toMatchObject({
      ref: 'main',
      'persist-credentials': false,
    });
    expect(workflow.jobs.repair.if).toBe(
      "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'",
    );
    expect(workflow.jobs.repair.environment).toBe('release-repair');
    expect(workflow.jobs.repair.steps[0].with).toMatchObject({
      ref: 'main',
      'persist-credentials': false,
    });
    expect(source).toContain('github.event.release.tag_name');
    expect(source).toContain('github.event.release.name');
    expect(source).toContain('--from-event');
    expect(source).not.toContain('RELEASE_PUSH_TOKEN');
    expect(source).not.toContain('RELEASE_CUT_TOKEN');
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(workflow.jobs['repair-on-publish'].permissions).toEqual({ contents: 'write' });
    expect(workflow.jobs.repair.permissions).toEqual({ contents: 'write' });
  });

  it('protects only the privileged Flatpak publish phase', () => {
    const workflow = loadWorkflow('flatpak');
    expect(workflow.jobs.flatpak.environment).toBeUndefined();
    expect(workflow.jobs.publish.environment).toBe('release');
    expect(workflow.jobs.publish.if).toContain("github.event_name == 'push'");
    expect(read('.github/workflows/flatpak.yaml')).toContain(
      '^refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+$',
    );
    expect(read('.github/workflows/flatpak.yaml')).toContain(
      'RELEASE_REF_PROTECTED: ${{ github.ref_protected }}',
    );
  });

  it('labels same-repo PRs from the trusted base ref only', () => {
    const workflow = loadWorkflow('labeler');
    const source = read('.github/workflows/labeler.yaml');
    expect(workflow.on.pull_request_target).toBeUndefined();
    expect(workflow.on.pull_request.types).toEqual([
      'opened',
      'edited',
      'reopened',
      'synchronize',
      'ready_for_review',
    ]);
    expect(workflow.permissions).toEqual({
      contents: 'read',
    });
    expect(workflow.jobs.label.permissions).toEqual({
      contents: 'read',
      'pull-requests': 'write',
    });
    expect(workflow.jobs.label.if).toBe(
      'github.event.pull_request.head.repo.full_name == github.repository',
    );
    const checkout = workflow.jobs.label.steps.find((step) =>
      step.uses?.startsWith('actions/checkout@'),
    );
    expect(checkout.with).toMatchObject({
      ref: '${{ github.event.pull_request.base.sha }}',
      'persist-credentials': false,
    });
    expect(source).not.toContain('pull_request.head.sha');
  });

  it('keeps the completed one-time secret migration removed', () => {
    expect(existsSync('.github/workflows/migrate-release-secrets.yaml')).toBe(false);
  });

  it('requires the protected release tag to match package.json before draft creation', () => {
    const workflow = loadWorkflow('release');
    const steps = workflow.jobs['authorize-release'].steps;
    const checkoutAt = steps.findIndex((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkoutAt).toBeGreaterThanOrEqual(0);
    const verifyAt = steps.findIndex(
      (step) =>
        typeof step.run === 'string' &&
        step.run.includes('RELEASE_REF_NAME') &&
        step.run.includes("require('./package.json').version"),
    );
    expect(verifyAt).toBeGreaterThan(checkoutAt);
    expect(workflow.jobs['schema-release-compare'].needs).toBe('authorize-release');
  });

  it('records an active v* tag ruleset that blocks creation, updates, and deletion', () => {
    const ruleset = JSON.parse(read('.github/rulesets/release-tags.json'));
    expect(ruleset).toMatchObject({
      name: 'release tags',
      target: 'tag',
      enforcement: 'active',
      conditions: { ref_name: { include: ['refs/tags/v*'] } },
    });
    expect(ruleset.rules.map(({ type }) => type).sort()).toEqual([
      'creation',
      'deletion',
      'update',
    ]);
    expect(ruleset.bypass_actors).toEqual([
      { actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' },
    ]);
  });

  it('does not run Semgrep in any GitHub Actions workflow or action', () => {
    const workflowFiles = readdirSync('.github/workflows')
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => `.github/workflows/${name}`);
    const actionFiles = readdirSync('.github/actions', { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) =>
        ['action.yaml', 'action.yml']
          .map((name) => `.github/actions/${entry.name}/${name}`)
          .filter((file) => existsSync(file)),
      );
    const files = [...workflowFiles, ...actionFiles];
    expect(files.length).toBeGreaterThan(4);
    for (const file of files) {
      const source = read(file);
      expect(source, file).not.toMatch(/requirements-semgrep|check:semgrep|Install Semgrep/i);
    }
  });

  it('records an active main merge queue ruleset with admin bypass', () => {
    const ruleset = JSON.parse(read('.github/rulesets/main-merge-queue.json'));
    expect(ruleset).toMatchObject({
      name: 'main merge queue',
      target: 'branch',
      enforcement: 'active',
      conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } },
    });
    expect(ruleset.bypass_actors).toEqual([
      { actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' },
    ]);
  });
});
