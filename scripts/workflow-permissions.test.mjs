// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflowsDir = path.join(root, '.github/workflows');
const workflowFiles = fs
  .readdirSync(workflowsDir)
  .filter((name) => /\.ya?ml$/.test(name))
  .sort();

function topLevelPermissionViolations(permissions) {
  if (permissions === 'read-all') return [];
  if (permissions === 'write-all') return ['permissions: write-all'];
  if (permissions === undefined || permissions === null) return ['missing top-level permissions'];
  if (typeof permissions !== 'object' || Array.isArray(permissions)) {
    return [`unsupported top-level permissions: ${String(permissions)}`];
  }
  return Object.entries(permissions)
    .filter(([, value]) => value !== 'read' && value !== 'none')
    .map(([scope, value]) => `${scope}: ${String(value)}`);
}

describe('workflow token permissions', () => {
  it('discovers every workflow file', () => {
    expect(workflowFiles.length).toBeGreaterThan(10);
    expect(workflowFiles).toContain('scorecard.yaml');
  });

  it('declares read-only top-level permissions in every workflow', () => {
    const violations = workflowFiles.flatMap((file) => {
      const workflow = load(fs.readFileSync(path.join(workflowsDir, file), 'utf8'));
      const errors = topLevelPermissionViolations(workflow.permissions);
      return errors.map((error) => `${file}: ${error}`);
    });
    expect(violations, 'top-level workflow permissions must be read-only or empty').toEqual([]);
  });

  it('flags missing, write-all, and scoped write top-level permissions', () => {
    expect(topLevelPermissionViolations(undefined)).toEqual(['missing top-level permissions']);
    expect(topLevelPermissionViolations('write-all')).toEqual(['permissions: write-all']);
    expect(topLevelPermissionViolations({ contents: 'read' })).toEqual([]);
    expect(topLevelPermissionViolations({})).toEqual([]);
    expect(topLevelPermissionViolations('read-all')).toEqual([]);
    expect(topLevelPermissionViolations({ contents: 'write', 'pull-requests': 'read' })).toEqual([
      'contents: write',
    ]);
  });
});
