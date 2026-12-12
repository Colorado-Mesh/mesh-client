import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { clearAllRoomEphemeralAdminPasswords } from '@/renderer/lib/meshcoreInfraAdminSecrets';
import { setMeshcoreRepeaterCredential } from '@/renderer/lib/meshcoreRepeaterCredentialStorage';
import {
  clearAllMeshcoreRepeaterEphemeralPasswords,
  setMeshcoreRepeaterEphemeralPassword,
} from '@/renderer/lib/meshcoreRepeaterSession';
import {
  getMeshcoreRoomCredential,
  setMeshcoreRoomCredential,
} from '@/renderer/lib/meshcoreRoomCredentialStorage';
import {
  getCachedSecureSecret,
  meshcoreRepeaterSecretKey,
  meshcoreRoomSecretKey,
} from '@/renderer/lib/secureSecretStorage';

import { useMeshcoreRepeaterRemoteAuth } from './useMeshcoreRepeaterRemoteAuth';

const addToastMock = vi.fn();

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock('../components/Toast', () => ({
  useToast: () => ({ addToast: addToastMock }),
}));

function RepeaterAuthProbe({
  nodeId,
  repeaterName,
  hwModel,
  onAuthed,
}: {
  nodeId: number;
  repeaterName: string;
  hwModel?: string;
  onAuthed?: () => void;
}) {
  const { ensureRepeaterAuth, RemoteAuthModal } = useMeshcoreRepeaterRemoteAuth();
  const [result, setResult] = useState<{ ok: boolean; saved?: boolean } | null>(null);

  return (
    <>
      <button
        type="button"
        onClick={() => {
          void ensureRepeaterAuth(nodeId, repeaterName, hwModel)
            .then((auth) => {
              setResult(auth);
              if (auth.ok) onAuthed?.();
            })
            .catch(() => {
              // catch-no-log-ok: test probe — rejection asserted via UI state absence
            });
        }}
      >
        request-auth
      </button>
      {result != null && <output data-testid="auth-result">{JSON.stringify(result)}</output>}
      {RemoteAuthModal}
    </>
  );
}

describe('useMeshcoreRepeaterRemoteAuth', () => {
  beforeEach(() => {
    localStorage.clear();
    clearAllMeshcoreRepeaterEphemeralPasswords();
    clearAllRoomEphemeralAdminPasswords();
    vi.mocked(window.electronAPI.appSettings.set).mockClear();
    vi.mocked(window.electronAPI.secureSecrets.set).mockClear();
    vi.mocked(window.electronAPI.secureSecrets.set).mockResolvedValue({
      available: true,
      persistent: true,
      verified: true,
    });
    addToastMock.mockClear();
  });

  it('resolves immediately when a saved credential exists', async () => {
    await setMeshcoreRepeaterCredential(0xabc, { password: 'secret' });

    render(<RepeaterAuthProbe nodeId={0xabc} repeaterName="Test Repeater" />);
    fireEvent.click(screen.getByText('request-auth'));

    await waitFor(() => {
      expect(screen.getByTestId('auth-result')).toHaveTextContent(JSON.stringify({ ok: true }));
    });
    expect(screen.queryByText('repeatersPanel.remoteAuthTitle')).not.toBeInTheDocument();
  });

  it('opens modal when no saved credential exists', async () => {
    render(<RepeaterAuthProbe nodeId={0xdef} repeaterName="Fresh Repeater" />);
    fireEvent.click(screen.getByText('request-auth'));

    expect(await screen.findByText('repeatersPanel.remoteAuthTitle')).toBeInTheDocument();
    expect(screen.queryByTestId('auth-result')).not.toBeInTheDocument();
  });

  it('resolves immediately when an ephemeral session password exists', async () => {
    setMeshcoreRepeaterEphemeralPassword(0xdef, 'session-only');

    render(<RepeaterAuthProbe nodeId={0xdef} repeaterName="Fresh Repeater" />);
    fireEvent.click(screen.getByText('request-auth'));

    await waitFor(() => {
      expect(screen.getByTestId('auth-result')).toHaveTextContent(JSON.stringify({ ok: true }));
    });
    expect(screen.queryByText('repeatersPanel.remoteAuthTitle')).not.toBeInTheDocument();
  });

  it('keeps the read-only modal open when persisting the password fails', async () => {
    vi.mocked(window.electronAPI.secureSecrets.set).mockRejectedValueOnce(new Error('ipc down'));

    function ReadOnlyProbe() {
      const { ensureReadOnlyPassword, RemoteAuthModal } = useMeshcoreRepeaterRemoteAuth();
      const [result, setResult] = useState<{ ok: boolean; saved?: boolean } | null>(null);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              void ensureReadOnlyPassword(0x501, 'Repeater RO').then(setResult);
            }}
          >
            request-readonly
          </button>
          {result != null && <output data-testid="auth-result">{JSON.stringify(result)}</output>}
          {RemoteAuthModal}
        </>
      );
    }

    const user = userEvent.setup();
    render(<ReadOnlyProbe />);
    await user.click(screen.getByText('request-readonly'));
    await user.type(screen.getByLabelText('repeatersPanel.remoteAuthLabel'), 'readonly-secret');
    await user.click(screen.getByText('repeatersPanel.remoteAuthContinue'));

    await waitFor(() => {
      expect(addToastMock).toHaveBeenCalledWith(
        'repeatersPanel.rememberPasswordSaveFailed',
        'error',
      );
    });
    expect(screen.getByText('repeatersPanel.readOnlyAuthTitle')).toBeInTheDocument();
    expect(screen.queryByTestId('auth-result')).not.toBeInTheDocument();
  });

  it('continues the awaiting action after Continue even when Remember persist fails', async () => {
    const onAuthed = vi.fn();
    vi.mocked(window.electronAPI.secureSecrets.set).mockRejectedValueOnce(new Error('ipc down'));

    const user = userEvent.setup();
    render(<RepeaterAuthProbe nodeId={0xdef} repeaterName="Fresh Repeater" onAuthed={onAuthed} />);

    await user.click(screen.getByText('request-auth'));
    await user.type(screen.getByLabelText('repeatersPanel.remoteAuthLabel'), 'secret');
    await user.click(screen.getByText('repeatersPanel.remoteAuthContinue'));

    await waitFor(() => {
      expect(screen.getByTestId('auth-result')).toHaveTextContent(
        JSON.stringify({ ok: true, saved: false }),
      );
    });
    expect(onAuthed).toHaveBeenCalledTimes(1);
    expect(addToastMock).toHaveBeenCalledWith('repeatersPanel.rememberPasswordSaveFailed', 'error');
  });

  it('skips modal when room has saved admin password', async () => {
    await setMeshcoreRoomCredential(0x111, { guestPassword: '', adminPassword: 'room-admin' });
    render(<RepeaterAuthProbe nodeId={0x111} repeaterName="Room A" hwModel="Room" />);
    fireEvent.click(screen.getByText('request-auth'));
    await waitFor(() => {
      expect(screen.getByTestId('auth-result')).toHaveTextContent(JSON.stringify({ ok: true }));
    });
    expect(screen.queryByText('repeatersPanel.remoteAuthTitle')).not.toBeInTheDocument();
  });

  it('Remember for Room writes room credential adminPassword not repeater key', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <RepeaterAuthProbe nodeId={0x222} repeaterName="Room B" hwModel="Room" />,
    );
    await user.click(screen.getByText('request-auth'));
    await user.type(screen.getByLabelText('repeatersPanel.remoteAuthLabel'), 'room-secret');
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByText('repeatersPanel.remoteAuthContinue'));

    await waitFor(() => {
      expect(screen.getByTestId('auth-result')).toHaveTextContent(
        JSON.stringify({ ok: true, saved: true }),
      );
    });
    expect(getMeshcoreRoomCredential(0x222)?.adminPassword).toBe('room-secret');
    expect(getCachedSecureSecret(meshcoreRoomSecretKey(0x222))).toContain('room-secret');
    expect(getCachedSecureSecret(meshcoreRepeaterSecretKey(0x222))).toBeNull();
  });

  it('rejects the previous waiter when a second auth prompt supersedes it', async () => {
    function DualAuthProbe() {
      const { ensureRepeaterAuth, ensureReadOnlyPassword, RemoteAuthModal } =
        useMeshcoreRepeaterRemoteAuth();
      const [first, setFirst] = useState<{ ok: boolean } | null>(null);
      const [second, setSecond] = useState<{ ok: boolean } | null>(null);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              void ensureRepeaterAuth(0x401, 'First').then(setFirst);
            }}
          >
            open-admin
          </button>
          <button
            type="button"
            onClick={() => {
              void ensureReadOnlyPassword(0x402, 'Second').then(setSecond);
            }}
          >
            open-readonly
          </button>
          {first != null && <output data-testid="first-result">{JSON.stringify(first)}</output>}
          {second != null && <output data-testid="second-result">{JSON.stringify(second)}</output>}
          {RemoteAuthModal}
        </>
      );
    }

    const user = userEvent.setup();
    render(<DualAuthProbe />);
    await user.click(screen.getByText('open-admin'));
    expect(await screen.findByText('repeatersPanel.remoteAuthTitle')).toBeInTheDocument();
    await user.click(screen.getByText('open-readonly'));
    await waitFor(() => {
      expect(screen.getByTestId('first-result')).toHaveTextContent(JSON.stringify({ ok: false }));
    });
    expect(screen.queryByTestId('second-result')).not.toBeInTheDocument();
    expect(screen.getByText('repeatersPanel.readOnlyAuthTitle')).toBeInTheDocument();
  });

  it('dismisses RemoteAuthModal on Escape via cancellation without closing a parent modal underneath', async () => {
    const user = userEvent.setup();
    const onParentEscape = vi.fn();
    const onDocKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onParentEscape();
    };
    document.addEventListener('keydown', onDocKeyDown);
    function StackedModalProbe() {
      const { ensureRepeaterAuth, RemoteAuthModal } = useMeshcoreRepeaterRemoteAuth();
      const [result, setResult] = useState<{ ok: boolean; saved?: boolean } | null>(null);
      return (
        <>
          <div role="dialog" aria-modal="true" aria-label="Node Details">
            <button
              type="button"
              onClick={() => {
                void ensureRepeaterAuth(0x333, 'Ridge Repeater').then(setResult);
              }}
            >
              open-auth
            </button>
          </div>
          {result != null && <output data-testid="auth-result">{JSON.stringify(result)}</output>}
          {RemoteAuthModal}
        </>
      );
    }

    try {
      render(<StackedModalProbe />);
      await user.click(screen.getByText('open-auth'));
      expect(await screen.findByText('repeatersPanel.remoteAuthTitle')).toBeInTheDocument();

      await user.keyboard('{Escape}');
      await waitFor(() => {
        expect(screen.queryByText('repeatersPanel.remoteAuthTitle')).not.toBeInTheDocument();
        expect(screen.getByTestId('auth-result')).toHaveTextContent(JSON.stringify({ ok: false }));
      });
      expect(onParentEscape).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', onDocKeyDown);
    }
  });
});
