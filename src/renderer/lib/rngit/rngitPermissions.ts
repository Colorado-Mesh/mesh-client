/** Structured permissions model for rngit `.allowed` rules (`perm:who` lines). */

export type RngitPermKey =
  'read' | 'write' | 'release' | 'issues' | 'proposals' | 'admin' | 'create';

export type RngitReadMode = 'public' | 'restricted' | 'blocked';

export interface RngitIdentityRule {
  hash: string;
  perms: RngitPermKey[];
}

export interface RngitPermissionModel {
  readMode: RngitReadMode;
  identities: RngitIdentityRule[];
  /** Comments and rules this editor does not model (e.g. write:all); preserved verbatim. */
  extraLines: string[];
}

const RNGIT_PERMISSION_LABELS: Record<RngitPermKey, string> = {
  read: 'r',
  write: 'w',
  release: 'rel',
  issues: 'i',
  proposals: 'p',
  admin: 'adm',
  create: 'c',
};

const WORD_TO_PERMS: Record<string, RngitPermKey[]> = {
  r: ['read'],
  read: ['read'],
  rw: ['read', 'write'],
  readwrite: ['read', 'write'],
  w: ['write'],
  write: ['write'],
  c: ['create'],
  create: ['create'],
  rel: ['release'],
  release: ['release'],
  i: ['issues'],
  interact: ['issues'],
  issues: ['issues'],
  p: ['proposals'],
  propose: ['proposals'],
  proposals: ['proposals'],
  adm: ['admin'],
  admin: ['admin'],
};

function parsePermWords(words: string[]): RngitPermKey[] {
  const out: RngitPermKey[] = [];
  for (const raw of words) {
    const mapped = WORD_TO_PERMS[raw.toLowerCase()] ?? [];
    for (const p of mapped) if (!out.includes(p)) out.push(p);
  }
  return out;
}

export function isValidRngitIdentityHash(raw: string): boolean {
  const clean = raw.trim().toLowerCase();
  if (clean.length !== 32) return false;
  for (const ch of clean) if (!'0123456789abcdef'.includes(ch)) return false;
  return true;
}

export function parseRngitRules(text: string): RngitPermissionModel {
  const extraLines: string[] = [];
  const byHash = new Map<string, RngitPermKey[]>();
  let sawPublic = false;
  let sawBlocked = false;

  const touch = (hash: string): RngitPermKey[] => {
    let perms = byHash.get(hash);
    if (!perms) {
      perms = [];
      byHash.set(hash, perms);
    }
    return perms;
  };

  const items: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      extraLines.push(line);
      continue;
    }
    if (line.includes(',')) {
      for (const part of line.split(',')) {
        const item = part.trim();
        if (item) items.push(item);
      }
      continue;
    }
    items.push(line);
  }

  for (const line of items) {
    const colon = line.indexOf(':');
    if (colon <= 0) {
      extraLines.push(line);
      continue;
    }
    const words = line.slice(0, colon).trim().toLowerCase().split(/\s+/).filter(Boolean);
    const whoRaw = line
      .slice(colon + 1)
      .trim()
      .toLowerCase();
    if (words.length === 0 || !whoRaw || whoRaw.includes(':')) {
      extraLines.push(line);
      continue;
    }
    const perms = parsePermWords(words);
    if (perms.length === 0) {
      extraLines.push(line);
      continue;
    }
    const isAll = whoRaw === 'all' || whoRaw === 'a' || whoRaw === 'everyone';
    const isNone = whoRaw === 'none' || whoRaw === 'n' || whoRaw === 'nobody';
    if (isAll || isNone) {
      if (perms.includes('read')) {
        if (isAll) sawPublic = true;
        if (isNone) sawBlocked = true;
        // Mixed shorthands such as `rw:all` / `rw:none` carry non-read grants
        // too. Preserve them as standalone rules so editing read visibility
        // cannot silently widen write access.
        for (const perm of perms) {
          if (perm === 'read') continue;
          extraLines.push(`${RNGIT_PERMISSION_LABELS[perm]}:${isAll ? 'all' : 'none'}`);
        }
      } else {
        extraLines.push(line);
      }
      continue;
    }
    if (!isValidRngitIdentityHash(whoRaw)) {
      extraLines.push(line);
      continue;
    }
    const hash = whoRaw;
    const list = touch(hash);
    if (perms.includes('admin')) {
      byHash.set(hash, ['admin']);
      continue;
    }
    // An admin already holds all permissions; other explicit lines for that
    // identity are redundant once it is parsed as admin.
    if (list.includes('admin')) continue;
    for (const p of perms) if (!list.includes(p)) list.push(p);
  }

  const identities: RngitIdentityRule[] = [];
  for (const [hash, perms] of byHash) identities.push({ hash, perms });
  const readMode: RngitReadMode = sawBlocked ? 'blocked' : sawPublic ? 'public' : 'restricted';
  return { readMode, identities, extraLines };
}

export interface GenerateRngitRulesOptions {
  /** True when the target is a repository inside a group that grants public read. */
  groupPublicRead?: boolean;
  /** Include the group-level create permission (groups and node defaults). */
  allowCreate?: boolean;
}

function orderedPerms(
  perms: RngitPermKey[],
  readMode: RngitReadMode,
  allowCreate: boolean,
): RngitPermKey[] {
  const order: RngitPermKey[] = [
    ...(readMode === 'restricted' ? (['read'] as const) : []),
    'write',
    'release',
    'issues',
    'proposals',
    ...(allowCreate ? (['create'] as const) : []),
  ];
  return order.filter((p) => perms.includes(p));
}

/**
 * Emit canonical rules. Public read emits r:all and suppresses redundant per-identity
 * r lines; admin identities emit adm:hash (plus one explicit reader when needed to
 * override a public group); whitespace inside permissions is avoided because rngit's
 * server validator rejects it.
 */
export function generateRngitRules(
  model: RngitPermissionModel,
  opts: GenerateRngitRulesOptions = {},
): string {
  const lines = [...model.extraLines];
  if (model.readMode === 'public') lines.push('r:all');
  if (model.readMode === 'blocked') lines.push('r:none');
  const hasRestrictedReader = model.identities.some(
    (identity) =>
      isValidRngitIdentityHash(identity.hash) &&
      (identity.perms.includes('admin') || identity.perms.includes('read')),
  );
  if (model.readMode === 'restricted' && opts.groupPublicRead && !hasRestrictedReader) {
    lines.push('r:none');
  }

  const allowCreate = opts.allowCreate ?? false;
  const validIdentities = model.identities.filter(
    (identity) => isValidRngitIdentityHash(identity.hash) && identity.perms.length > 0,
  );
  for (const identity of validIdentities) {
    if (identity.perms.includes('admin')) {
      lines.push(`adm:${identity.hash}`);
      continue;
    }
    const perms = orderedPerms(identity.perms, model.readMode, allowCreate).filter(
      (p) => !(model.readMode === 'public' && p === 'read'),
    );
    for (const p of perms) {
      lines.push(`${RNGIT_PERMISSION_LABELS[p]}:${identity.hash}`);
    }
    if (!allowCreate && identity.perms.includes('create')) {
      lines.push(`c:${identity.hash}`);
    }
  }

  const needsAdminReadOverride =
    model.readMode === 'restricted' &&
    Boolean(opts.groupPublicRead) &&
    !validIdentities.some(
      (identity) => !identity.perms.includes('admin') && identity.perms.includes('read'),
    );
  const firstAdmin = validIdentities.find((identity) => identity.perms.includes('admin'));
  if (needsAdminReadOverride && firstAdmin) {
    lines.push(`r:${firstAdmin.hash}`);
  }
  return lines.join('\n');
}

export function canonicalizeRngitRules(text: string, opts: GenerateRngitRulesOptions = {}): string {
  return generateRngitRules(parseRngitRules(text), opts);
}

export function rulesGrantPublicRead(text: string): boolean {
  return parseRngitRules(text).readMode === 'public';
}

export function rewriteRulesPublicRead(text: string): string {
  const model = parseRngitRules(text);
  return generateRngitRules({ ...model, readMode: 'public' }, { allowCreate: true });
}

export function rewriteRulesPrivate(text: string, groupPublicRead = false): string {
  const model = parseRngitRules(text);
  const hasReader = model.identities.some(
    (identity) => identity.perms.includes('admin') || identity.perms.includes('read'),
  );
  const readMode = groupPublicRead && !hasReader ? 'blocked' : 'restricted';
  return generateRngitRules({ ...model, readMode }, { allowCreate: true, groupPublicRead });
}
