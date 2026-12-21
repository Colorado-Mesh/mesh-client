import type { Translate } from '../translateTypes';

export type RngitAddressKind = 'repo' | 'node' | 'incomplete' | 'invalid';

export interface RngitAddressAnalysis {
  kind: RngitAddressKind;
  /** Normalized rns:// URL when kind is repo. */
  url?: string;
  hash?: string;
}

const VALID_PART = /^[A-Za-z0-9._-]+$/;

/**
 * Analyze an rns:// input before calling the sidecar so bare node addresses and
 * incomplete repo paths get a helpful message instead of raw invalid_url.
 */
export function analyzeRngitAddress(raw: string): RngitAddressAnalysis {
  const trimmed = raw.trim();
  if (trimmed.slice(0, 6).toLowerCase() !== 'rns://') return { kind: 'invalid' };
  const rest = trimmed.slice(6);
  const slash = rest.indexOf('/');
  const hashRaw = slash === -1 ? rest : rest.slice(0, slash);
  if (hashRaw.length !== 32) return { kind: 'invalid' };
  for (const ch of hashRaw) {
    if (!'0123456789abcdefABCDEF'.includes(ch)) return { kind: 'invalid' };
  }
  const hash = hashRaw.toLowerCase();
  let tail = slash === -1 ? '' : rest.slice(slash + 1);
  while (tail.endsWith('/')) tail = tail.slice(0, -1);
  if (!tail) return { kind: 'node', hash };
  const parts = tail.split('/');
  if (parts.length === 1 && parts[0]) return { kind: 'incomplete', hash, url: `rns://${hash}/` };
  if (
    parts.length === 2 &&
    parts.every((part) => part.length > 0 && part.length <= 128 && VALID_PART.test(part))
  ) {
    return { kind: 'repo', hash, url: `rns://${hash}/${parts[0]}/${parts[1]}` };
  }
  return { kind: 'invalid' };
}

/**
 * Map raw rngit sidecar error codes to human-readable copy. Unknown node/transport
 * details fall through as plain text; callers render the result as text, never HTML.
 */
export function humanizeRngitError(raw: string | null | undefined, t: Translate): string | null {
  if (!raw) return null;
  const text = raw.trim();
  if (!text) return null;
  switch (text) {
    case 'invalid_url':
      return t('rngit.errors.invalidUrl');
    case 'node_address_not_repo':
      return t('rngit.errors.nodeAddressNotRepo');
    case 'address_needs_repo':
      return t('rngit.errors.addressNeedsRepo');
    case 'not_live':
      return t('rngit.errors.notLive');
    case 'perms_admin_only':
      return t('rngit.errors.permsAdminOnly');
    case 'perms_group_not_found':
      return t('rngit.errors.permsGroupNotFound');
    case 'content_source_required':
      return t('rngitHost.errors.contentSourceRequired');
    case 'content_source_invalid':
      return t('rngitHost.errors.contentSourceInvalid');
    case 'content_source_not_from_picker':
      return t('rngitHost.errors.contentSourceNotFromPicker');
    case 'invalid_group_name':
      return t('rngitHost.errors.invalidGroupName');
    case 'invalid_repo_name':
      return t('rngitHost.errors.invalidRepoName');
    case 'invalid_source':
      return t('rngitHost.errors.invalidSource');
    case 'invalid_tag':
      return t('rngit.errors.invalidTag');
    case 'invalid_artifact_name':
      return t('rngit.errors.invalidArtifactName');
    case 'invalid_parent_dir':
    case 'invalid_dest_dir':
    case 'parent_dir_not_from_picker':
    case 'dest_dir_not_from_picker':
    case 'path_not_from_picker':
      return t('rngit.errors.invalidPath');
    case 'invalid_identity_hash':
      return t('rngit.errors.invalidIdentityHash');
    case 'invalid_display_name':
      return t('rngitHost.errors.invalidDisplayName');
    case 'invalid_rule_line':
      return t('rngit.errors.invalidRuleLine');
    case 'rules_too_long':
      return t('rngit.errors.rulesTooLong');
    case 'invalid_scope':
      return t('rngit.errors.invalidScope');
    case 'work_text_too_long':
      return t('rngit.errors.workTextTooLong');
    case 'local_repo_not_found':
      return t('rngit.errors.localRepoNotFound');
    case 'local_repo_missing':
      return t('rngit.errors.localRepoMissing');
    case 'invalid_job_kind':
    case 'invalid_operation':
      return t('rngit.errors.invalidOperation');
    case 'clone_destination_exists':
      return t('rngit.errors.cloneDestinationExists');
    case 'local_repo_save_failed':
      return t('rngit.errors.localRepoSaveFailed');
    case 'job_limit_reached':
      return t('rngit.errors.jobLimitReached');
    case 'job_cancellation_unavailable':
      return t('rngit.errors.jobCancellationUnavailable');
    case 'rules_target_required':
      return t('rngitHost.errors.rulesTargetRequired');
    case 'rules_target_superseded':
      return t('rngitHost.errors.rulesTargetSuperseded');
    case 'rules_load_failed':
      return t('rngitHost.errors.rulesLoadFailed');
    case 'rules_save_failed':
      return t('rngitHost.errors.rulesSaveFailed');
    case 'invalid_ref':
      return t('rngit.errors.invalidRef');
    case 'host_start_superseded':
      return t('rngitHost.errors.hostStartSuperseded');
    default:
      break;
  }
  if (text.startsWith('invalid_rule_line:')) {
    return t('rngit.errors.invalidRuleLine', { line: text.slice('invalid_rule_line:'.length) });
  }
  if (text.startsWith('verification_failed:')) {
    return t('rngit.errors.verificationFailed', {
      detail: text.slice('verification_failed:'.length).trim(),
    });
  }
  if (text.startsWith('node_not allowed') || text === 'not_allowed' || text === 'Not allowed') {
    return t('rngit.errors.notAllowed');
  }
  if (text.startsWith('node_not found')) return t('rngit.errors.notFound');
  if (text.startsWith('node_bad request')) return t('rngit.errors.badRequest');
  if (text.startsWith('node_server error')) return t('rngit.errors.serverError');
  if (text.startsWith('transport error:')) {
    return t('rngit.errors.transport', { detail: text.slice('transport error:'.length).trim() });
  }
  if (text.startsWith('git error:')) {
    return t('rngit.errors.git', { detail: text.slice('git error:'.length).trim() });
  }
  return text;
}
