#!/usr/bin/env node
/**
 * Prepend the download guide and schema line to an existing draft GitHub release body.
 *
 * Markdown is rebuilt from trusted schema job outputs (env), not read from a
 * downloaded artifact — avoids CodeQL `js/file-access-to-http` (file → GitHub API).
 */
import { pathToFileURL } from 'node:url';
import { trustedReleaseTag, trustedSchemaVersion } from './ci-schema-release-compare.mjs';
import {
  authToken,
  ensureGithubDraftRelease,
  getRelease,
  listReleasesForTag,
  patchRelease,
  resolveTag,
  resolveTargetCommitish,
} from './github-release-api.mjs';

import {
  formatReleaseDownloadsMarkdown,
  formatReleaseSchemaLine,
} from './release-downloads-note.mjs';

const GUIDE_MARKER = '<!-- mesh-client-release-guide -->';
/** Current guide block plus the separate blocks it replaced. */
const MANAGED_BLOCKS = [
  /<!-- mesh-client-release-guide -->[\s\S]*?<!-- mesh-client-release-guide -->\r?\n?/g,
  /<!-- mesh-client-schema-compare -->[\s\S]*?<!-- mesh-client-schema-compare -->\r?\n?/g,
  /<!-- mesh-client-macos-install -->[\s\S]*?<!-- mesh-client-macos-install -->\r?\n?/g,
];

/**
 * @param {string} existingBody
 * @param {string} guideMarkdown
 */
export function mergeReleaseGuideIntoReleaseBody(existingBody, guideMarkdown) {
  const note = `${GUIDE_MARKER}\n${guideMarkdown.trim()}\n${GUIDE_MARKER}`;
  let rest = existingBody;
  for (const block of MANAGED_BLOCKS) rest = rest.replace(block, '');
  rest = rest.trim();
  return rest ? `${note}\n\n${rest}\n` : `${note}\n`;
}

/**
 * Only a draft may receive schema-note patches — never fall back to a published release.
 * @param {Array<{ draft?: boolean }>} releases
 * @param {string} tag
 */
export function requireDraftReleaseForSchemaPatch(releases, tag) {
  const draft = releases.find((r) => r.draft === true);
  if (!draft) {
    throw new Error(`No release found for ${tag}`);
  }
  return draft;
}

/**
 * Build the one-line schema note from compare-job outputs (env).
 * @param {NodeJS.ProcessEnv} [env]
 */
export function schemaMarkdownFromCompareOutputs(env = process.env) {
  const currSchema = trustedSchemaVersion(env.MESH_CLIENT_SCHEMA_CURR);
  const prevRaw = env.MESH_CLIENT_SCHEMA_PREV;
  const prevSchema =
    typeof prevRaw === 'string' && prevRaw !== '' && /^\d+$/.test(prevRaw)
      ? trustedSchemaVersion(prevRaw)
      : null;
  const prevTagRaw = env.MESH_CLIENT_SCHEMA_PREV_TAG;
  const prevTag =
    typeof prevTagRaw === 'string' && prevTagRaw !== '' ? trustedReleaseTag(prevTagRaw) : null;
  return formatReleaseSchemaLine({ currSchema, prevSchema, prevTag });
}

/**
 * @param {string | undefined} raw
 * @returns {number | undefined}
 */
export function parseOptionalReleaseId(raw) {
  if (typeof raw !== 'string' || raw === '') {
    return undefined;
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(`RELEASE_ID must be numeric (got ${JSON.stringify(raw)})`);
  }
  return Number(raw);
}

/**
 * @param {{
 *   tag: string,
 *   token: string,
 *   markdown: string,
 *   releaseId?: number,
 *   targetCommitish?: string,
 *   ensureDraft?: typeof ensureGithubDraftRelease,
 *   getReleaseById?: typeof getRelease,
 *   listReleases?: typeof listReleasesForTag,
 *   patch?: typeof patchRelease,
 * }} opts
 */
export async function patchDraftReleaseSchemaNote(opts) {
  const ensureDraft = opts.ensureDraft ?? ensureGithubDraftRelease;
  const getReleaseById = opts.getReleaseById ?? getRelease;
  const listReleases = opts.listReleases ?? listReleasesForTag;
  const patch = opts.patch ?? patchRelease;

  /** @type {{ id: number, draft?: boolean, body?: string | null }} */
  let draft;
  if (opts.releaseId != null) {
    // Prefer prepare's release_id — avoids List Releases lag right after create.
    draft = await getReleaseById(opts.releaseId, opts.token);
    if (draft.draft !== true) {
      throw new Error(`Release ${opts.releaseId} for ${opts.tag} is not a draft`);
    }
  } else {
    const ensured = await ensureDraft({
      tag: opts.tag,
      token: opts.token,
      targetCommitish: opts.targetCommitish,
      allowCreate: false,
    });
    draft =
      ensured?.draft === true
        ? ensured
        : requireDraftReleaseForSchemaPatch(await listReleases(opts.tag, opts.token), opts.tag);
  }

  const body = mergeReleaseGuideIntoReleaseBody(
    draft.body ?? '',
    `${formatReleaseDownloadsMarkdown(opts.tag)}\n\n${opts.markdown.trim()}`,
  );
  await patch(draft.id, opts.token, { body });
  console.debug(`[ci-patch-draft-release-schema-note] Updated draft body for ${opts.tag}`);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--markdown-file')) {
    throw new Error(
      'Usage: ci-patch-draft-release-schema-note.mjs (pass MESH_CLIENT_SCHEMA_* env from schema-release-compare; --markdown-file removed for CodeQL)',
    );
  }

  const markdown = schemaMarkdownFromCompareOutputs(process.env);
  const tag = resolveTag(argv, process.env);
  const token = authToken(process.env);
  await patchDraftReleaseSchemaNote({
    tag,
    token,
    markdown,
    releaseId: parseOptionalReleaseId(process.env.RELEASE_ID),
    targetCommitish: resolveTargetCommitish(process.env),
  });
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (entry && import.meta.url === entry) {
  main().catch((error) => {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`[ci-patch-draft-release-schema-note] ${detail}`);
    process.exit(1);
  });
}
