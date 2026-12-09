import { redactMeshcomSecretsInText } from '../shared/meshcomCommandSecrets';
import { redactMeshcoreCliSecretsInText } from '../shared/meshcoreCliSecrets';

/**
 * Redact values that could leak from an error message, stack trace, or log line
 * before it goes into a public GitHub issue or public-safe crash bundle zip.
 *
 * Best-effort defense-in-depth on top of {@link sanitizeLogMessage} (which only strips
 * control characters):
 * - user home directory paths (`/Users/name`, `/home/name`, `C:\Users\name`)
 * - embedded credentials in URLs (`mqtt://user:pass@host`)
 * - Authorization: Bearer credentials
 * - key/value secrets (`password`, `token`, `secret`, `api_key`, `auth`, `bearer`)
 * - MeshCore CLI secrets (`set wifi.pwd`, `set pin`, `password …`, …)
 * - MeshCom sensitive `--` flags (`--passwd`, `--setpwd`, `--webpwd`, `--btcode`)
 * - long hex strings (32+ chars: identity/destination hashes, keys)
 *
 * Keeps enough structure (filenames, `<user>` placeholder, short prefixes) to stay
 * useful for triage while honoring the consent promise that identities, credentials,
 * and local paths are not included.
 */
export function redactSensitiveForReport(text: string): string {
  const withGenericRedactions = text
    // Windows user profile paths → C:\Users\<user>
    .replace(/([A-Za-z]:\\Users\\)[^\\/\r\n]+/g, '$1<user>')
    // POSIX home paths → /home/<user> or /Users/<user>
    .replace(/((?:\/home|\/Users)\/)[^/\r\n]+/g, '$1<user>')
    // Embedded URL credentials → scheme://<redacted>@host
    .replace(/(\b[a-z][a-z0-9+.-]{1,15}:\/\/)[^/\s@:]+:[^/\s@]+@/gi, '$1<redacted>@')
    // Authorization: Bearer <credential> (space-separated header form)
    .replace(/\bbearer\s+\S+/gi, 'Bearer <redacted>')
    // key/value secrets → key=<redacted>
    .replace(
      /\b(pass(?:word)?|secret|token|api[_-]?key|auth|bearer)\b(\s*[:=]\s*)\S+/gi,
      '$1$2<redacted>',
    )
    // long hex runs (identity/destination hashes, keys) → <redacted-hex>
    .replace(/\b[0-9a-fA-F]{32,}\b/g, '<redacted-hex>');

  return redactMeshcomSecretsInText(redactMeshcoreCliSecretsInText(withGenericRedactions));
}
