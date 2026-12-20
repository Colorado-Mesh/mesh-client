/** Destructive infra CLI verbs — matches MeshMonitor remote-admin guard (+ poweroff). */
export const MESHCORE_REPEATER_CLI_DANGER_PATTERN =
  /(reboot|erase|clkreboot|factory|shutdown|poweroff)/i;

/**
 * Non-destructive commands that still lock or retune the radio, so the CLI
 * confirm modal must accept them before they are sent.
 * `set cad on` can lock the radio for about 4 seconds. FEM TX gain is Station G3 only.
 */
const MESHCORE_REPEATER_CLI_CONFIRM_COMMANDS = new Set([
  'set cad on',
  'set radio.fem.txgain on',
  'set radio.fem.txgain off',
]);

export function isMeshcoreRepeaterCliDangerCommand(command: string): boolean {
  const trimmed = command.trim().toLowerCase();
  // These setters/commands consume the remainder as data, even when it contains a destructive verb.
  if (
    /^(?:set (?:name|owner\.info|guest\.password|ro\.password) |room\.post )/.test(trimmed) &&
    !/[\r\n]/.test(trimmed)
  )
    return false;
  // A flood-scope label, not a destructive verb, even when the name contains one.
  if (/^region default \S+$/.test(trimmed) && !/[\r\n]/.test(trimmed)) return false;
  if (MESHCORE_REPEATER_CLI_CONFIRM_COMMANDS.has(trimmed)) return true;
  return MESHCORE_REPEATER_CLI_DANGER_PATTERN.test(trimmed);
}

/** Commands after which the repeater restarts on its own (cached Status uptime is invalid). */
export function isMeshcoreRepeaterRebootCommand(command: string): boolean {
  const trimmed = command.trim().toLowerCase();
  return trimmed === 'reboot' || trimmed === 'clkreboot';
}
