// @vitest-environment node
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

/**
 * Guard: Linux in-app pairing must not await BlueZ outside the pair-flow deadline. A hung
 * `is_paired` / `register_agent` / `set_trusted` / `device_addresses` call used to outlive the
 * sidecar's 60 s flow (and the Electron proxy's HTTP budget), and a slow `set_trusted` could turn
 * an established pairing into a failure.
 *
 * `linux_pairing.rs` only compiles on Linux with the `gatt-ble` feature, so a Rust test cannot run
 * in the macOS pre-commit hook. This source guard runs on every platform;
 * `scripts/precommit-tests.mjs` appends it whenever the Rust file is staged.
 */
const SOURCE = readFileSync(
  join(__dirname, '../../reticulum-sidecar/src/gatt/linux_pairing.rs'),
  'utf-8',
);

function pairFlow(): string {
  const start = SOURCE.indexOf('pub async fn pair_with_pin');
  const end = SOURCE.indexOf('\n/// Remove the BlueZ device object', start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return SOURCE.slice(start, end);
}

describe('Linux pairing flow deadlines', () => {
  it('starts the flow deadline before the permit and passes it to each step', () => {
    const flow = pairFlow();
    expect(flow).toMatch(/INTERACTIVE_PAIR_FLOW_TIMEOUT/);
    expect(flow).toMatch(/PAIR_FLOW_TIMEOUT/);
    expect(flow).toMatch(/let deadline = tokio::time::Instant::now\(\) \+ flow_timeout;/);
    expect(flow).toMatch(/acquire\(addr, "pair", flow_timeout\)/);
    expect(SOURCE).toMatch(
      /const INTERACTIVE_PAIR_FLOW_TIMEOUT: Duration = Duration::from_secs\(120\);/,
    );
    expect(SOURCE).toMatch(/const PAIR_FLOW_TIMEOUT: Duration = Duration::from_secs\(60\);/);
    expect(flow).toMatch(
      /within\(\s*"pair",\s*remaining\(deadline, STATE_TIMEOUT\),\s*open_adapter_for\(target\),?\s*\)/,
    );
    expect(flow).toMatch(/ensure_device_known\(&adapter, target, deadline\)/);
  });

  it('bounds is_paired and register_agent by the remaining deadline', () => {
    const flow = pairFlow();
    expect(flow).toMatch(/within\(\s*"is-paired",\s*remaining\(deadline, STATE_TIMEOUT\),/);
    expect(flow).toMatch(/within\(\s*"register agent",\s*remaining\(deadline, STATE_TIMEOUT\),/);
  });

  it('keeps set_trusted bounded and best-effort in both success paths', () => {
    const flow = pairFlow();
    expect(flow.match(/trust_best_effort\(&device, deadline\)/g) ?? []).toHaveLength(2);

    const helperStart = SOURCE.indexOf('async fn trust_best_effort');
    expect(helperStart).toBeGreaterThanOrEqual(0);
    const helper = SOURCE.slice(
      helperStart,
      SOURCE.indexOf('\nfn is_retryable_pair_error', helperStart),
    );
    expect(helper).toMatch(/remaining\(deadline, STATE_TIMEOUT\)/);
    expect(helper).toMatch(/tokio::time::timeout\(budget, device\.set_trusted\(true\)\)/);
    expect(helper).toMatch(/let _ = /);
  });

  it('bounds the device-address lookup and discovery wait together', () => {
    const start = SOURCE.indexOf('async fn ensure_device_known_once');
    expect(start).toBeGreaterThanOrEqual(0);
    const once = SOURCE.slice(start, SOURCE.indexOf('\npub async fn pair_state', start));
    expect(once).toMatch(/tokio::time::timeout\(\s*budget,\s*async \{/);
    expect(once).toMatch(/device_addresses\(\)/);
    expect(once).toMatch(/wait_for_device\(adapter, addr\)\.await/);
  });

  it('uses an LE-only discovery filter before starting discovery', () => {
    const start = SOURCE.indexOf('async fn wait_for_device');
    expect(start).toBeGreaterThanOrEqual(0);
    const wait = SOURCE.slice(start, SOURCE.indexOf('\nasync fn ensure_device_known', start));
    expect(wait).toMatch(/use_le_only_discovery\(adapter\)\.await/);
    expect(wait.indexOf('use_le_only_discovery')).toBeLessThan(
      wait.indexOf('adapter.discover_devices()'),
    );
    expect(SOURCE).toMatch(/transport: DiscoveryTransport::Le/);
  });

  it('uses one deadline for pair-state and unpair (permit wait plus BlueZ calls)', () => {
    const stateStart = SOURCE.indexOf('pub async fn pair_state');
    const state = SOURCE.slice(
      stateStart,
      SOURCE.indexOf('/// A single `Device1.Pair` attempt', stateStart),
    );
    expect(state).toMatch(/let deadline = tokio::time::Instant::now\(\) \+ STATE_TIMEOUT;/);
    expect(state).toMatch(/acquire\(addr, "pair-state", STATE_TIMEOUT\)/);
    expect(state).toMatch(/within\(\s*"pair-state",\s*remaining\(deadline, STATE_TIMEOUT\),/);

    const unpairStart = SOURCE.indexOf('pub async fn unpair');
    const unpair = SOURCE.slice(unpairStart, SOURCE.indexOf('/// Drop the bond for', unpairStart));
    expect(unpair).toMatch(/let deadline = tokio::time::Instant::now\(\) \+ STATE_TIMEOUT;/);
    expect(unpair).toMatch(/acquire\(addr, "unpair", STATE_TIMEOUT\)/);
    expect(unpair).toMatch(/within\(\s*"unpair",\s*remaining\(deadline, STATE_TIMEOUT\),/);
  });
});
