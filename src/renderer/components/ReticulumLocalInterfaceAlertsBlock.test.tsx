/**
 * @vitest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (opts && 'count' in opts) return `${key}:${opts.count}`;
      if (opts && 'name' in opts) return `${key}:${opts.name}`;
      return key;
    },
  }),
}));

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import en from '@/renderer/locales/en/translation.json';

import { ReticulumLocalInterfaceAlertsBlock } from './ReticulumLocalInterfaceAlertsBlock';

describe('ReticulumLocalInterfaceAlertsBlock', () => {
  it('shows BLE offline hint that recommends remove-and-re-add', () => {
    render(
      <ReticulumLocalInterfaceAlertsBlock
        alerts={[
          {
            reason: 'enabled_down',
            iface: {
              id: 'rnode-ble',
              name: 'RNode 41F4',
              type: 'rnode',
              enabled: true,
              status: 'down',
              serial_port: 'ble://eccf2847-e1fd-3f5f-0811-064db1639a3d',
            },
          },
        ]}
        availablePorts={[]}
      />,
    );

    expect(
      screen.getByText('connectionPanel.reticulumLocalInterfaces.offline:RNode 41F4'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('connectionPanel.reticulumLocalInterfaces.offlineHintBle'),
    ).toBeInTheDocument();
  });

  it('tells the user to restart after a PIN-dialog disconnect without removing the interface', () => {
    render(
      <ReticulumLocalInterfaceAlertsBlock
        alerts={[
          {
            reason: 'enabled_down',
            iface: {
              id: 'rnode-ble',
              name: 'RNode 41F4',
              type: 'rnode',
              enabled: true,
              status: 'down',
              serial_port: 'ble://eccf2847-e1fd-3f5f-0811-064db1639a3d',
            },
          },
        ]}
        availablePorts={[]}
        blePairingInterruptedNames={['RNode 41F4']}
        onRestartStack={() => undefined}
      />,
    );

    expect(
      screen.getByText('connectionPanel.reticulumLocalInterfaces.offlineHintBlePairingInterrupted'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('connectionPanel.reticulumLocalInterfaces.offlineHintBle'),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'connectionPanel.reticulumLocalInterfaces.restartStackAria',
      }),
    ).toBeInTheDocument();
  });

  it('shows stale-bond BLE hint when the name is flagged', () => {
    render(
      <ReticulumLocalInterfaceAlertsBlock
        alerts={[
          {
            reason: 'enabled_down',
            iface: {
              id: 'rnode-ble',
              name: 'RNode 41F4',
              type: 'rnode',
              enabled: true,
              status: 'down',
              serial_port: 'ble://eccf2847-e1fd-3f5f-0811-064db1639a3d',
            },
          },
        ]}
        availablePorts={[]}
        bleBondRemovedNames={['RNode 41F4']}
      />,
    );

    expect(
      screen.getByText('connectionPanel.reticulumLocalInterfaces.offlineHintBleBondStale'),
    ).toBeInTheDocument();
  });

  it('shows fast-flap lockout copy and hides Restart stack', async () => {
    const onRestartStack = vi.fn();
    const { container } = render(
      <ReticulumLocalInterfaceAlertsBlock
        alerts={[
          {
            reason: 'tcp_fast_flap',
            iface: {
              id: 'ratspeak',
              name: 'Ratspeak',
              type: 'tcp',
              enabled: true,
              status: 'down',
              host: 'rns.ratspeak.org',
              port: 4242,
            },
          },
        ]}
        availablePorts={[]}
        onRestartStack={onRestartStack}
      />,
    );

    expect(
      screen.getByText('connectionPanel.reticulumLocalInterfaces.tcpFastFlap:Ratspeak'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('connectionPanel.reticulumLocalInterfaces.tcpFastFlapHint'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: 'connectionPanel.reticulumLocalInterfaces.restartStackAria',
      }),
    ).not.toBeInTheDocument();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Reticulum BLE offline hint copy', () => {
  it('tells users to Forget and re-pair a stale BLE RNode bond via Admin Bluetooth', () => {
    const hint = en.connectionPanel.reticulumLocalInterfaces.offlineHintBle;
    expect(hint).toMatch(/remove this interface and add it back/i);
    expect(hint).toMatch(/Pick device/);
    const interrupted =
      en.connectionPanel.reticulumLocalInterfaces.offlineHintBlePairingInterrupted;
    expect(interrupted).toMatch(/Restart the stack/i);
    expect(interrupted).toMatch(/operating system/i);
    expect(interrupted).not.toMatch(/macOS/);
    expect(interrupted).toMatch(/Leave this interface in place/i);
    expect(interrupted).not.toMatch(/remove this interface/i);
    const stale = en.connectionPanel.reticulumLocalInterfaces.offlineHintBleBondStale;
    expect(stale).toMatch(/Forget this RNode/i);
    expect(stale).toMatch(/Reticulum Admin/);
    expect(stale).toMatch(/Clear paired \/ Start pairing/);
  });
});
