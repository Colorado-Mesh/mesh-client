import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import type { RfDiagnosticRow } from '@/renderer/lib/types';

import { ReticulumDiagnosticsSection } from './ReticulumDiagnosticsSection';

const repairReticulumConfig = vi.hoisted(() => vi.fn());
const addToastMock = vi.hoisted(() => vi.fn());
const restartStackMock = vi.hoisted(() => vi.fn());
const sessionState = vi.hoisted(() => ({ available: true }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params && Object.keys(params).length > 0 ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

vi.mock('@/renderer/components/Toast', () => ({
  useToast: () => ({ addToast: addToastMock }),
}));

vi.mock('@/renderer/lib/sessions/reticulumSession', () => ({
  tryGetReticulumSession: () =>
    sessionState.available ? { restartStack: restartStackMock } : null,
}));

vi.mock('@/renderer/lib/reticulum/reticulumConfigAudit', async (importOriginal) => {
  const mod = await importOriginal<Record<string, unknown>>();
  return {
    ...mod,
    repairReticulumConfig,
  };
});

const reticulumRow: RfDiagnosticRow = {
  kind: 'rf',
  id: 'rf:1:reticulum/audit/ghost_interface/tcp-1',
  nodeId: 1,
  condition: 'reticulum/audit/ghost_interface',
  cause: 'ghost',
  severity: 'error',
  detectedAt: Date.now(),
  causeI18n: {
    key: 'diagnosticsPanel.reticulum.audit.ghost_interface',
    params: { name: 'Dublin', message: 'ghost' },
  },
  reticulumInterfaceId: 'tcp-1',
  reticulumRepairKind: 'repair_config',
};

describe('ReticulumDiagnosticsSection', () => {
  it('renders runtime row via translateReticulumDiagnosticCause', () => {
    const runtimeRow: RfDiagnosticRow = {
      kind: 'rf',
      id: 'rf:1:reticulum/rns-not-ready',
      nodeId: 1,
      condition: 'reticulum/rns-not-ready',
      cause: 'RNS stack is not ready',
      severity: 'warning',
      detectedAt: Date.now(),
      causeI18n: { key: 'diagnosticsPanel.reticulum.runtime.rnsNotReady' },
    };
    render(<ReticulumDiagnosticsSection rows={[runtimeRow]} />);
    expect(screen.getByText('diagnosticsPanel.reticulum.runtime.rnsNotReady')).toBeInTheDocument();
  });

  it('renders announce-bus-pressure tips and Open Interfaces action', async () => {
    const user = userEvent.setup();
    const onNavigateToConnection = vi.fn();
    const pressureRow: RfDiagnosticRow = {
      kind: 'rf',
      id: 'rf:1:reticulum/announce-bus-pressure',
      nodeId: 1,
      condition: 'reticulum/announce-bus-pressure',
      cause: 'announce pressure',
      severity: 'warning',
      detectedAt: Date.now(),
      causeI18n: {
        key: 'diagnosticsPanel.reticulum.runtime.announceBusPressureHot',
        params: {
          hotInterface: 'Dublin',
          boundaryHubs: 'Dublin, BTB',
          txSaturatedIfaces: 'Dublin',
        },
      },
      reticulumRepairKind: 'open_interfaces',
    };
    render(
      <ReticulumDiagnosticsSection
        rows={[pressureRow]}
        onNavigateToConnection={onNavigateToConnection}
      />,
    );
    expect(
      screen.getByText(
        'diagnosticsPanel.reticulum.runtime.announceBusPressureHot:{"hotInterface":"Dublin","boundaryHubs":"Dublin, BTB","txSaturatedIfaces":"Dublin"}',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'diagnosticsPanel.reticulum.runtime.announceBusPressureTipHotInterface:{"name":"Dublin"}',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'diagnosticsPanel.reticulum.runtime.announceBusPressureTipBoundaryHubs:{"hubs":"Dublin, BTB"}',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'diagnosticsPanel.reticulum.runtime.announceBusPressureTipTxSaturated:{"names":"Dublin"}',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('diagnosticsPanel.reticulum.runtime.announceBusPressureTipDisableHubs'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('diagnosticsPanel.reticulum.runtime.announceBusPressureTipShareInstance'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('diagnosticsPanel.reticulum.runtime.announceBusPressureTipAnnounceInterval'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('diagnosticsPanel.reticulum.runtime.announceBusPressureTipWait'),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', {
        name: 'diagnosticsPanel.reticulum.action.open_interfaces',
      }),
    );
    expect(onNavigateToConnection).toHaveBeenCalledTimes(1);
  });

  it('renders audit rows with repair action', () => {
    render(<ReticulumDiagnosticsSection rows={[reticulumRow]} />);
    expect(screen.getByText('diagnosticsPanel.reticulum.action.repair_config')).toBeInTheDocument();
    expect(
      screen.getByText(
        'diagnosticsPanel.reticulum.audit.ghost_interface:{"name":"Dublin","message":"ghost"}',
      ),
    ).toBeInTheDocument();
  });

  it('runs disable_share_instance repair from the action button', async () => {
    const user = userEvent.setup();
    repairReticulumConfig.mockReset();
    repairReticulumConfig.mockResolvedValue({ ok: true, repaired: ['disable_share_instance'] });
    const shareRow: RfDiagnosticRow = {
      kind: 'rf',
      id: 'rf:1:reticulum/audit/shared_instance_conflict',
      nodeId: 1,
      condition: 'reticulum/audit/shared_instance_conflict',
      cause: 'conflict',
      severity: 'warning',
      detectedAt: Date.now(),
      causeI18n: {
        key: 'diagnosticsPanel.reticulum.audit.shared_instance_conflict',
        params: { name: '', message: 'conflict' },
      },
      reticulumRepairKind: 'disable_share_instance',
    };
    render(<ReticulumDiagnosticsSection rows={[shareRow]} />);
    expect(screen.getByText('reticulum.systemRns.whyNotSupported')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'reticulum.systemRns.learnMoreAria' })).toHaveAttribute(
      'href',
      expect.stringContaining('#using-mesh-client-with-other-reticulum-apps'),
    );
    expect(
      screen.getByText('diagnosticsPanel.reticulum.action.disable_share_instance'),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', {
        name: 'diagnosticsPanel.reticulum.action.disable_share_instance',
      }),
    );
    await waitFor(() => {
      expect(repairReticulumConfig).toHaveBeenCalledWith(['disable_share_instance']);
    });
  });

  it('has no serious axe violations', async () => {
    const { container } = render(<ReticulumDiagnosticsSection rows={[reticulumRow]} />);
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('MAP-29: renders interface name from causeI18n.params.name even without quotes in cause', () => {
    render(<ReticulumDiagnosticsSection rows={[reticulumRow]} />);
    expect(screen.getByText('Dublin')).toBeInTheDocument();
  });

  it('MAP-29: encodes interfaceId with encodeURIComponent when disabling an interface', async () => {
    const user = userEvent.setup();
    const proxyPost = vi.fn().mockResolvedValue({});
    const prevApi = window.electronAPI;
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { ...prevApi, reticulum: { ...(prevApi?.reticulum ?? {}), proxyPost } },
    });
    try {
      const disableRow: RfDiagnosticRow = {
        kind: 'rf',
        id: 'rf:1:reticulum/tcp-connect-failed/slash',
        nodeId: 1,
        condition: 'reticulum/tcp-connect-failed',
        cause: 'TCP interface "Hub A/B" failed',
        severity: 'warning',
        detectedAt: Date.now(),
        reticulumInterfaceId: '../evil/id?x=1',
        reticulumRepairKind: 'disable',
      };
      render(<ReticulumDiagnosticsSection rows={[disableRow]} />);
      await user.click(
        screen.getByRole('button', { name: 'diagnosticsPanel.reticulum.action.disable' }),
      );
      await waitFor(() => {
        expect(proxyPost).toHaveBeenCalledWith(
          `/api/v1/interfaces/${encodeURIComponent('../evil/id?x=1')}/disable`,
          {},
        );
      });
    } finally {
      Object.defineProperty(window, 'electronAPI', { configurable: true, value: prevApi });
    }
  });

  it('MAP-29: hides Disable button when reticulumInterfaceId is missing', () => {
    const noIdRow: RfDiagnosticRow = {
      kind: 'rf',
      id: 'rf:1:reticulum/tcp-connect-failed/missing',
      nodeId: 1,
      condition: 'reticulum/tcp-connect-failed',
      cause: 'TCP interface "Orphan" failed',
      severity: 'warning',
      detectedAt: Date.now(),
      reticulumRepairKind: 'disable',
    };
    render(<ReticulumDiagnosticsSection rows={[noIdRow]} />);
    expect(
      screen.queryByRole('button', { name: 'diagnosticsPanel.reticulum.action.disable' }),
    ).toBeNull();
  });

  it('MAP-29: surfaces restartReticulumStack failure and unavailable results via toast', async () => {
    const user = userEvent.setup();
    addToastMock.mockReset();
    restartStackMock.mockReset();
    sessionState.available = true;
    restartStackMock.mockRejectedValueOnce(new Error('sidecar crashed'));

    const restartRow: RfDiagnosticRow = {
      kind: 'rf',
      id: 'rf:1:reticulum/rns-not-ready',
      nodeId: 1,
      condition: 'reticulum/rns-not-ready',
      cause: 'RNS stack is not ready',
      severity: 'warning',
      detectedAt: Date.now(),
      reticulumRepairKind: 'restart_stack',
    };
    render(<ReticulumDiagnosticsSection rows={[restartRow]} />);
    await user.click(
      screen.getByRole('button', { name: 'diagnosticsPanel.reticulum.action.restart_stack' }),
    );
    await waitFor(() => {
      expect(addToastMock).toHaveBeenCalledWith(
        expect.stringContaining('connectionPanel.reticulumInterfaces.restartStackFailed'),
        'error',
      );
    });

    addToastMock.mockReset();
    sessionState.available = false;
    await user.click(
      screen.getByRole('button', { name: 'diagnosticsPanel.reticulum.action.restart_stack' }),
    );
    await waitFor(() => {
      expect(addToastMock).toHaveBeenCalledWith(
        'connectionPanel.reticulumInterfaces.restartStackUnavailable',
        'warning',
      );
    });
    sessionState.available = true;
  });
});
