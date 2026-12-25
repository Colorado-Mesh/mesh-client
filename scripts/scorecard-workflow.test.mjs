// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, '.github/workflows/scorecard.yaml'), 'utf8');
const workflow = load(source);
const job = workflow.jobs.analysis;
const steps = job.steps;
const stepUsing = (prefix) => steps.find((step) => String(step.uses).startsWith(prefix));
const SHA_PIN_RE = /^[^/\s]+\/[^@\s]+@[0-9a-f]{40}$/;

describe('Scorecard workflow', () => {
  it('runs only on default-branch events that keep Scorecard results current', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['branch_protection_rule', 'push', 'schedule']);
    expect(workflow.on.branch_protection_rule).toBeNull();
    expect(workflow.on.push.branches).toEqual(['main']);
    expect(workflow.on.schedule).toEqual([{ cron: '15 14 * * 0' }]);
    expect(workflow.on).not.toHaveProperty('pull_request');
    expect(job.if).toBe('${{ github.event.repository.default_branch == github.ref_name }}');
    expect(source).not.toContain('cache-mode');
  });

  it('satisfies Scorecard publishing workflow restrictions', () => {
    expect(workflow.permissions).toEqual({});
    expect(workflow.env).toBeUndefined();
    expect(workflow.defaults).toBeUndefined();
    expect(job.permissions).toEqual({
      'security-events': 'write',
      'id-token': 'write',
    });
    expect(job['runs-on']).toBe('ubuntu-latest');
    expect(job.container).toBeUndefined();
    expect(job.services).toBeUndefined();

    const idTokenJobs = Object.entries(workflow.jobs)
      .filter(([, candidate]) => candidate.permissions?.['id-token'] === 'write')
      .map(([name]) => name);
    expect(idTokenJobs).toEqual(['analysis']);
  });

  it('pins every external action and uses the current Scorecard v2.6.0 configuration', () => {
    expect(steps.every((step) => SHA_PIN_RE.test(String(step.uses)))).toBe(true);

    expect(stepUsing('actions/checkout@').uses).toBe(
      'actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803',
    );
    const scorecard = stepUsing('ossf/scorecard-action@');
    expect(scorecard.uses).toBe('ossf/scorecard-action@23f22cd43608bae7a1f1fa2603d7314dee9538a5');
    expect(scorecard.with).toEqual({
      results_file: 'results.sarif',
      results_format: 'sarif',
      publish_results: true,
      fail_on_publish_error: true,
    });
    expect(stepUsing('actions/upload-artifact@').uses).toBe(
      'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9',
    );
    expect(stepUsing('github/codeql-action/upload-sarif@').uses).toBe(
      'github/codeql-action/upload-sarif@33d7b85da1a04171e211befe2c739303b9a4c066',
    );
  });

  it('uploads the SARIF artifact and code-scanning results even when analysis fails', () => {
    const artifact = steps.find((step) => String(step.uses).startsWith('actions/upload-artifact@'));
    expect(artifact.if).toBe('${{ always() }}');
    expect(artifact.with).toMatchObject({
      name: 'SARIF file',
      path: 'results.sarif',
      'retention-days': 5,
    });

    const sarif = steps.find((step) =>
      String(step.uses).startsWith('github/codeql-action/upload-sarif@'),
    );
    expect(sarif.if).toBe('${{ always() }}');
    expect(sarif.with).toEqual({ sarif_file: 'results.sarif' });
  });
});
