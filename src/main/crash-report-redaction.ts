import { redactMeshcomSecretsInText } from '../shared/meshcomCommandSecrets';
import { redactMeshcoreCliSecretsInText } from '../shared/meshcoreCliSecrets';

/**
 * Redact header, JSON, and key/value credentials. A credential may sit on the line after its
 * label, so run this on a whole message or stack before splitting it into lines. Line breaks are
 * kept, and a stack frame (`at …`) that follows a label is never taken for its value.
 */
export function redactCredentialsInText(text: string): string {
  return (
    text
      // Quoted values: "authToken":"…", { password: '…' }, and JSON nested in a JSON string, where
      // every quote is escaped (\"token\":\"…\"). The value ends at the first quote escaped as
      // deeply as the opening one, or at the end of the line when it was cut off.
      .replace(
        /\b([\w-]{0,40}(?:pass(?:word|wd|phrase)|pwd|secret|token|api[_-]?key|private[_-]?key)|pass|auth|psk|bearer|authorization)\b(\\*["']?\s*[:=]\s*)(\\*)(["'])(?:[^\r\n]*?(?<!\\)\3\4|[^\r\n]*)/gi,
        '$1$2$3$4<redacted>$3$4',
      )
      // Quoted keys with a bare value: "token":123
      .replace(
        /\b([\w-]{0,40}(?:pass(?:word|wd|phrase)|pwd|secret|token|api[_-]?key|private[_-]?key)|pass|auth|psk|bearer)(\\*["']\s*[:=]\s*)(?!\\*["'])[^\s,}\]]+/gi,
        '$1$2<redacted>',
      )
      // Authorization: Basic <credential>
      .replace(/\b(authorization\s*[:=]\s*basic\s+)(?!(?<=\n\s*)at\s)\S+/gi, '$1<redacted>')
      // Authorization with any other scheme, or none: drop the rest of the line
      .replace(
        /\b(authorization\s*[:=]\s*)(?!(?:bearer|basic)\b|["'\\<]|(?<=\n\s*)at\s)\S[^\r\n]*/gi,
        '$1<redacted>',
      )
      // Bearer <credential>, with or without a header name
      .replace(/\bbearer(\s+)(?!(?<=\n\s*)at\s)\S+/gi, 'Bearer$1<redacted>')
      // Basic <base64> without a header name. "basic" is also an English word, so the value must
      // look encoded (a digit, padding, or a lower-to-upper case change).
      .replace(
        /\b([Bb]asic|BASIC)(\s+)(?=[\w+/-]*(?:[a-z][A-Z]|\d|=))[\w+/-]{6,}={0,2}/g,
        '$1$2<redacted>',
      )
      // Unquoted key/value secrets: token=…
      .replace(
        /\b([\w-]{0,40}(?:pass(?:word|wd|phrase)|pwd|secret|token|api[_-]?key|private[_-]?key)|pass|auth|psk|bearer)\b(\s*[:=]\s*)(?!\\*["']|(?<=\n\s*)at\s)\S+/gi,
        '$1$2<redacted>',
      )
  );
}

/**
 * Redact values that could leak from an error message, stack trace, or log line
 * before it goes into a public GitHub issue or public-safe crash bundle zip.
 *
 * Best-effort defense-in-depth on top of {@link sanitizeLogMessage} (which only strips
 * control characters):
 * - TAK enrollment account names (written to the log by older versions)
 * - user home directory paths (`/Users/name`, `/home/name`, `C:\Users\name`)
 * - embedded credentials in URLs (`mqtt://user:pass@host`)
 * - header, JSON, and key/value credentials ({@link redactCredentialsInText})
 * - MeshCore CLI secrets (`set wifi.pwd`, `set pin`, `password …`, …)
 * - MeshCom sensitive `--` flags (`--passwd`, `--setpwd`, `--webpwd`, `--btcode`)
 * - long hex strings (32+ chars: identity/destination hashes, keys)
 *
 * Keeps enough structure (filenames, `<user>` placeholder, short prefixes) to stay
 * useful for triage while honoring the consent promise that identities, credentials,
 * and local paths are not included.
 */
export function redactSensitiveForReport(text: string): string {
  const withPathsAndUrls = text
    // The name can hold spaces, so match up to the fixed text that follows it.
    .replace(
      /(\[TakEnroll\] Enroll(?:ing|ed)) .+?(?= at \S+:\d+$|; \d+ CA certificate\(s\)$|$)/gm,
      '$1 <user>',
    )
    // Windows user profile paths → C:\Users\<user>. JSON text doubles each backslash, and nested
    // JSON doubles them again. A quote cannot be part of a Windows name, so it ends the match.
    .replace(/([a-z]:\\+Users\\+)[^\\/"\r\n]+/gi, '$1<user>')
    // POSIX home paths → /home/<user> or /Users/<user>
    .replace(/((?:\/home|\/Users)\/)[^/\r\n]+/g, '$1<user>')
    // Embedded URL credentials → scheme://<redacted>@host
    .replace(/(\b[a-z][a-z0-9+.-]{1,15}:\/\/)[^/\s@:]+:[^/\s@]+@/gi, '$1<redacted>@');

  const withGenericRedactions = redactCredentialsInText(withPathsAndUrls)
    // long hex runs (identity/destination hashes, keys) → <redacted-hex>
    .replace(/\b[0-9a-fA-F]{32,}\b/g, '<redacted-hex>');

  return redactMeshcomSecretsInText(redactMeshcoreCliSecretsInText(withGenericRedactions));
}
