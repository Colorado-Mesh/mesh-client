// Regression fixtures for the repo's Semgrep rules. Never imported or built.
// Annotations are parsed by scripts/check-semgrep-rules.mjs:
//   // ruleid: <rule-id>  -> a finding must start on this line
//   // ok: <rule-id>      -> no finding may start on this line
import fs from 'node:fs';

/** @param {string} p */
export function bracedDelete(p) {
  // ruleid: mesh-client-fs-check-then-use
  if (fs.existsSync(p)) {
    fs.unlinkSync(p);
  }
}

/** @param {string} p */
export function unbracedDelete(p) {
  if (fs.existsSync(p)) fs.unlinkSync(p); // ruleid: mesh-client-fs-check-then-use
}

/** @param {string} p @param {string} data */
export function unbracedWrite(p, data) {
  if (fs.existsSync(p)) fs.writeFileSync(p, data); // ruleid: mesh-client-fs-check-then-use
}

/** @param {string} p */
export function readOnlyIsFine(p) {
  // ok: mesh-client-fs-check-then-use
  if (fs.existsSync(p)) {
    return fs.readFileSync(p, 'utf8').length > 0;
  }
  return false;
}

/** @param {string} p */
export function forcedDeleteIsFine(p) {
  fs.rmSync(p, { force: true }); // ok: mesh-client-fs-check-then-use
}
