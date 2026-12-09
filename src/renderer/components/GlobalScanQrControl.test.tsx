import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import GlobalScanQrControl from '@/renderer/components/GlobalScanQrControl';
import type { Protocol } from '@/renderer/lib/protocols/Protocol';
import { MESH_PROTOCOL_STORAGE_KEY } from '@/renderer/lib/storedMeshProtocol';
import { setConnection, useConnectionStore } from '@/renderer/stores/connectionStore';
import { addIdentity, setActiveIdentity, useIdentityStore } from '@/renderer/stores/identityStore';
import { useNodeStore } from '@/renderer/stores/nodeStore';
import { __resetSarnegStoreForTests, useSarnegStore } from '@/renderer/stores/sarnegStore';
import { buildMeshcoreContactAddUri } from '@/shared/meshClientDeepLink';

const addToast = vi.fn();
const importMeshcoreContactFromQr = vi.fn();
const handleReticulumQrIngest = vi.fn();
const requestOpenSetting = vi.fn();
let mockDecodedQrText = buildMeshcoreContactAddUri({
  name: 'Global',
  publicKeyHex: 'e'.repeat(64),
  type: 1,
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock('@/renderer/components/Toast', () => ({
  useToast: () => ({ addToast }),
}));

vi.mock('@/renderer/lib/reticulum/handleReticulumQrIngest', () => ({
  handleReticulumQrIngest: (...args: unknown[]) => handleReticulumQrIngest(...args),
}));

vi.mock('@/renderer/lib/reticulum/showReticulumQrIngestToast', () => ({
  showReticulumQrIngestToast: () => true,
}));

vi.mock('@/renderer/lib/openSettingRequest', () => ({
  requestOpenSetting: (...args: unknown[]) => requestOpenSetting(...args),
}));

vi.mock('@/renderer/components/QrIngestControl', () => ({
  default: ({ onDecoded }: { onDecoded: (text: string) => void }) => (
    <button
      type="button"
      aria-label="mock-qr-ingest"
      onClick={() => {
        onDecoded(mockDecodedQrText);
      }}
    >
      ingest
    </button>
  ),
}));

describe('GlobalScanQrControl', () => {
  beforeEach(() => {
    addToast.mockReset();
    importMeshcoreContactFromQr.mockReset();
    handleReticulumQrIngest.mockReset();
    requestOpenSetting.mockReset();
    mockDecodedQrText = buildMeshcoreContactAddUri({
      name: 'Global',
      publicKeyHex: 'e'.repeat(64),
      type: 1,
    });
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    useConnectionStore.setState({ connections: {} });
    useNodeStore.setState({ nodes: {} });
    localStorage.removeItem(MESH_PROTOCOL_STORAGE_KEY);
    __resetSarnegStoreForTests();
  });

  it('routes a MeshCore contact QR through importMeshcoreContactFromQr', async () => {
    const user = userEvent.setup();
    importMeshcoreContactFromQr.mockResolvedValue({
      ok: true,
      kind: 'contact',
      toastKey: 'qrIngest.meshcoreContactImported',
    });
    const onHandled = vi.fn();
    render(
      <GlobalScanQrControl
        importMeshcoreContactFromQr={importMeshcoreContactFromQr}
        onHandled={onHandled}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'qrIngest.scanQrAria' }));
    await user.click(screen.getByLabelText('mock-qr-ingest'));
    await waitFor(() => {
      expect(importMeshcoreContactFromQr).toHaveBeenCalled();
    });
    expect(addToast).toHaveBeenCalledWith('qrIngest.meshcoreContactImported', 'success');
    expect(onHandled).toHaveBeenCalled();
  });

  it('CHAT-14: rejects SARNEG QR import on licensed Meshtastic before AppPanel mounts', async () => {
    const user = userEvent.setup();
    mockDecodedQrText = 'SARNEG1:BLACKHORSE';
    addIdentity({
      id: 'mt-licensed',
      protocol: { type: 'meshtastic' } as Protocol,
      signature: '100',
      transports: [],
      selfNodeNum: 100,
      createdAt: 1,
      lastSeenAt: 1,
    });
    setActiveIdentity('mt-licensed');
    setConnection('mt-licensed', { status: 'configured', myNodeNum: 100 });
    useNodeStore.setState({
      nodes: {
        'mt-licensed': {
          100: { nodeId: 100, isLicensed: true },
        },
      },
    });
    expect(useSarnegStore.getState().isLicensedBlocked).toBe(false);

    render(<GlobalScanQrControl />);
    await user.click(screen.getByRole('button', { name: 'qrIngest.scanQrAria' }));
    await user.click(screen.getByLabelText('mock-qr-ingest'));

    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith('sarneg.licensedDisabled', 'info');
    });
    expect(useSarnegStore.getState().primaryWord).toBeNull();
  });

  it('CHAT-14: rejects SARNEG QR import on Amateur-band MeshCom before AppPanel mounts', async () => {
    const user = userEvent.setup();
    mockDecodedQrText = 'SARNEG1:BLACKHORSE';
    addIdentity({
      id: 'mc-amateur',
      protocol: { type: 'meshcom' } as Protocol,
      signature: 'oe1abc',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    setActiveIdentity('mc-amateur');
    expect(useSarnegStore.getState().isLicensedBlocked).toBe(false);

    render(<GlobalScanQrControl />);
    await user.click(screen.getByRole('button', { name: 'qrIngest.scanQrAria' }));
    await user.click(screen.getByLabelText('mock-qr-ingest'));

    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith('sarneg.licensedDisabled', 'info');
    });
    expect(useSarnegStore.getState().primaryWord).toBeNull();
  });

  it('allows SARNEG QR import on MeshCore even when a licensed Meshtastic identity remains activeIdentityId', async () => {
    const user = userEvent.setup();
    mockDecodedQrText = 'SARNEG1:BLACKHORSE';
    addIdentity({
      id: 'mc-unlicensed',
      protocol: { type: 'meshcore' } as Protocol,
      signature: 'mc-1',
      transports: [],
      selfNodeNum: 55,
      createdAt: 1,
      lastSeenAt: 1,
    });
    addIdentity({
      id: 'mt-licensed',
      protocol: { type: 'meshtastic' } as Protocol,
      signature: '100',
      transports: [],
      selfNodeNum: 100,
      createdAt: 2,
      lastSeenAt: 2,
    });
    // Simulate connecting licensed Meshtastic (setting activeIdentityId), then switching UI back to MeshCore.
    setActiveIdentity('mt-licensed');
    setConnection('mc-unlicensed', { status: 'configured', myNodeNum: 55 });
    setConnection('mt-licensed', { status: 'configured', myNodeNum: 100 });
    useNodeStore.setState({
      nodes: {
        'mt-licensed': { 100: { nodeId: 100, isLicensed: true } },
      },
    });
    localStorage.setItem(MESH_PROTOCOL_STORAGE_KEY, 'meshcore');

    render(<GlobalScanQrControl />);
    await user.click(screen.getByRole('button', { name: 'qrIngest.scanQrAria' }));
    await user.click(screen.getByLabelText('mock-qr-ingest'));

    await waitFor(() => {
      expect(useSarnegStore.getState().primaryWord).toBe('BLACKHORSE');
    });
    expect(addToast).not.toHaveBeenCalledWith('sarneg.licensedDisabled', 'info');
  });
});
