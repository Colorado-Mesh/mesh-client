import { Mesh } from '@meshtastic/protobufs';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import type { MeshCoreSelfInfo } from '@/renderer/lib/meshcore/meshcoreHookTypes';
import {
  MESHCOM_CAPABILITIES,
  MESHCORE_CAPABILITIES,
  MESHTASTIC_CAPABILITIES,
  RETICULUM_CAPABILITIES,
} from '@/renderer/lib/radio/BaseRadioProvider';
import {
  generateConfigUrl,
  MESHTASTIC_CHANNEL_ROLE,
  type MeshtasticLoraConfig,
} from '@/shared/meshtasticUrlEncoder';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { APP_SETTINGS_STORAGE_KEY } from '../lib/appSettingsStorage';
import * as letsMeshJwt from '../lib/letsMeshJwt';
import { registerMeshtasticSession } from '../lib/sessions/meshtasticSession';
import RadioPanel, { ConfigNumber } from './RadioPanel';
import { ToastProvider } from './Toast';

vi.mock('./QrCodeImage', () => ({
  default: ({ value, ariaLabel }: { value: string; ariaLabel?: string }) => (
    <img alt={ariaLabel ?? 'qr'} data-qr-value={value} />
  ),
}));

/**
 * Returns true if the label element with the given text has a sibling HelpTooltip
 * (.cursor-help) inside the same flex row. Add entries to the checklists below
 * when introducing new technical/non-obvious fields to RadioPanel.
 */
function hasTooltipNext(labelText: string): boolean {
  const label = Array.from(document.querySelectorAll('label')).find(
    (el) => el.textContent?.trim() === labelText,
  );
  if (!label) return false;
  return label.parentElement?.querySelector('.cursor-help') !== null;
}

const defaultProps = {
  onSetConfig: vi.fn().mockResolvedValue(undefined),
  onCommit: vi.fn().mockResolvedValue(undefined),
  onSetChannel: vi.fn().mockResolvedValue(undefined),
  onClearChannel: vi.fn().mockResolvedValue(undefined),
  channelConfigs: [] as {
    index: number;
    name: string;
    role: number;
    psk: Uint8Array;
    uplinkEnabled: boolean;
    downlinkEnabled: boolean;
    positionPrecision: number;
  }[],
  isConnected: false,
  onReboot: vi.fn().mockResolvedValue(undefined),
  onShutdown: vi.fn().mockResolvedValue(undefined),
  onFactoryReset: vi.fn().mockResolvedValue(undefined),
  onResetNodeDb: vi.fn().mockResolvedValue(undefined),
};

function meshcoreSelfInfo(advLat: number, advLon: number): MeshCoreSelfInfo {
  return {
    name: 'Self',
    publicKey: new Uint8Array(32),
    type: 1,
    txPower: 20,
    advLat,
    advLon,
    manualAddContacts: false,
    radioFreq: 915_000_000,
    multiAcks: 0,
    advertLocPolicy: 0,
    telemetryModeBase: 0,
    telemetryModeLoc: 0,
    telemetryModeEnv: 0,
  };
}

describe('RadioPanel accessibility', () => {
  it('has no axe violations with empty channel configs', async () => {
    const { container } = render(
      <ToastProvider>
        <RadioPanel {...defaultProps} />
      </ToastProvider>,
    );
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

// ─── HelpTooltip coverage checklist ────────────────────────────────────────
// These tests act as a regression guard AND a living checklist.
// When adding new technical/non-obvious fields to RadioPanel, add them here
// so that missing tooltips are caught before they ship.

describe('RadioPanel HelpTooltip coverage — LoRa params', () => {
  it('Bandwidth, Coding Rate, and TX Power each have a help tooltip', () => {
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          // onApplyLoraParams triggers the MeshCore LoRa section which always
          // shows the custom RF params (Bandwidth / Coding Rate / TX Power)
          onApplyLoraParams={vi.fn().mockResolvedValue(undefined)}
          loraConfig={{ freq: 915_000_000, bw: 125_000, sf: 12, cr: 5, txPower: 20 }}
        />
      </ToastProvider>,
    );

    expect(hasTooltipNext('Bandwidth')).toBe(true);
    expect(hasTooltipNext('Coding Rate')).toBe(true);
    expect(hasTooltipNext('TX Power')).toBe(true);
  });
});

describe('RadioPanel MeshCore Device User / Identity', () => {
  async function openDeviceUserSection(user: ReturnType<typeof userEvent.setup>) {
    const userDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Device User / Identity';
    });
    expect(userDetails).toBeDefined();
    await user.click(userDetails!.querySelector('summary')!);
    return userDetails!;
  }

  it('enables Apply and calls onSetOwner when MeshCore capabilities provide the handler', async () => {
    const user = userEvent.setup();
    const onSetOwner = vi.fn().mockResolvedValue(undefined);
    const { container } = render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          onSetOwner={onSetOwner}
        />
      </ToastProvider>,
    );

    await openDeviceUserSection(user);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();

    const nameInput = screen.getByLabelText('Name');
    await user.clear(nameInput);
    await user.type(nameInput, 'WisMesh Tag');

    const applyButton = screen.getByRole('button', { name: 'Apply Device User / Identity' });
    expect(applyButton).toBeEnabled();
    await user.click(applyButton);

    await waitFor(() => {
      expect(onSetOwner).toHaveBeenCalledWith({
        longName: 'WisMesh Tag',
        shortName: '',
        isLicensed: false,
      });
    });
  });

  it('keeps Apply disabled when MeshCore capabilities are set but onSetOwner is missing', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ToastProvider>
        <RadioPanel {...defaultProps} isConnected capabilities={MESHCORE_CAPABILITIES} />
      </ToastProvider>,
    );

    await openDeviceUserSection(user);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();

    expect(screen.getByRole('button', { name: 'Apply Device User / Identity' })).toBeDisabled();
  });

  it('prefills the MeshCore name field from deviceOwner', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          deviceOwner={{ longName: 'TagName', shortName: '', isLicensed: false }}
          onSetOwner={vi.fn().mockResolvedValue(undefined)}
        />
      </ToastProvider>,
    );

    await openDeviceUserSection(user);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();

    expect(screen.getByLabelText('Name')).toHaveValue('TagName');
  });
});

describe('RadioPanel MeshCore Import Config JSON', () => {
  it('applies the name and radio settings of a companion file that also holds lists', async () => {
    const user = userEvent.setup();
    const onSetOwner = vi.fn().mockResolvedValue(undefined);
    const onApplyLoraParams = vi.fn().mockResolvedValue(undefined);
    const onImportMeshcoreDeviceBackup = vi.fn().mockResolvedValue(undefined);
    const raw = JSON.stringify({
      name: 'Ridge Relay',
      radio_settings: {
        frequency: 910525,
        bandwidth: 62500,
        spreading_factor: 7,
        coding_rate: 5,
        tx_power: 22,
      },
      contacts: [{ public_key: Array.from({ length: 32 }, (_, i) => i) }],
    });
    let picker: HTMLInputElement | undefined;

    const realCreate = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = realCreate(tag);
      if (tag === 'input') {
        picker = el as HTMLInputElement;
        picker.click = () => undefined;
      }
      return el;
    });
    try {
      render(
        <ToastProvider>
          <RadioPanel
            {...defaultProps}
            isConnected
            capabilities={MESHCORE_CAPABILITIES}
            onSetOwner={onSetOwner}
            onApplyLoraParams={onApplyLoraParams}
            onImportMeshcoreDeviceBackup={onImportMeshcoreDeviceBackup}
          />
        </ToastProvider>,
      );
      await user.click(screen.getByRole('button', { name: 'Import Config JSON' }));
      expect(picker).toBeDefined();
      Object.defineProperty(picker, 'files', {
        value: [{ text: () => Promise.resolve(raw) }],
      });
      picker!.onchange?.(new Event('change'));

      await waitFor(() => {
        expect(onApplyLoraParams).toHaveBeenCalledWith({
          freq: 910525000,
          bw: 62500,
          sf: 7,
          cr: 5,
          txPower: 22,
        });
      });
      expect(onImportMeshcoreDeviceBackup).toHaveBeenCalledWith(raw, 'merge');
      expect(onSetOwner).toHaveBeenCalledWith(expect.objectContaining({ longName: 'Ridge Relay' }));
    } finally {
      createSpy.mockRestore();
    }
  });

  it('persists MQTT identity offline even when companion list merge fails', async () => {
    const user = userEvent.setup();
    const persistSpy = vi
      .spyOn(letsMeshJwt, 'tryPersistMeshcoreIdentityFromRadioExport')
      .mockResolvedValue(true);
    const onImportMeshcoreDeviceBackup = vi
      .fn()
      .mockRejectedValue(new Error('Not connected to radio'));
    const publicKey = Array.from({ length: 32 }, (_, i) => i + 1);
    const privateKey = Array.from({ length: 32 }, (_, i) => i + 33);
    const raw = JSON.stringify({
      name: 'Offline Node',
      public_key: publicKey,
      private_key: privateKey,
      contacts: [{ public_key: Array.from({ length: 32 }, (_, i) => 100 + i) }],
    });
    let picker: HTMLInputElement | undefined;

    const realCreate = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = realCreate(tag);
      if (tag === 'input') {
        picker = el as HTMLInputElement;
        picker.click = () => undefined;
      }
      return el;
    });
    try {
      render(
        <ToastProvider>
          <RadioPanel
            {...defaultProps}
            isConnected={false}
            capabilities={MESHCORE_CAPABILITIES}
            onImportMeshcoreDeviceBackup={onImportMeshcoreDeviceBackup}
          />
        </ToastProvider>,
      );
      await user.click(screen.getByRole('button', { name: 'Import Config JSON' }));
      expect(picker).toBeDefined();
      Object.defineProperty(picker, 'files', {
        value: [{ text: () => Promise.resolve(raw) }],
      });
      picker?.onchange?.(new Event('change'));

      await waitFor(() => {
        expect(persistSpy).toHaveBeenCalled();
      });
      const firstCall = persistSpy.mock.calls[0];
      expect(firstCall).toBeDefined();
      expect(firstCall?.[0]).toEqual(Uint8Array.from(publicKey));
      expect(firstCall?.[1]).toEqual(Uint8Array.from(privateKey));
      expect(onImportMeshcoreDeviceBackup).toHaveBeenCalledWith(raw, 'merge');
      expect(
        await screen.findByText(
          /Identity saved\. Channel and contact lists need a connected radio: Not connected to radio/,
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Failed to parse config/)).not.toBeInTheDocument();
    } finally {
      createSpy.mockRestore();
      persistSpy.mockRestore();
    }
  });

  it('uses public-key helper for public-only import and does not claim identity when persist fails', async () => {
    const user = userEvent.setup();
    const persistFullSpy = vi
      .spyOn(letsMeshJwt, 'tryPersistMeshcoreIdentityFromRadioExport')
      .mockResolvedValue(false);
    const persistPubSpy = vi
      .spyOn(letsMeshJwt, 'tryPersistMeshcorePublicKeyFromRadio')
      .mockResolvedValue(false);
    const onImportMeshcoreDeviceBackup = vi
      .fn()
      .mockRejectedValue(new Error('Not connected to radio'));
    const publicKey = Array.from({ length: 32 }, (_, i) => i + 1);
    const raw = JSON.stringify({
      name: 'PubOnly',
      public_key: publicKey,
      contacts: [{ public_key: Array.from({ length: 32 }, (_, i) => 100 + i) }],
    });
    let picker: HTMLInputElement | undefined;

    const realCreate = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = realCreate(tag);
      if (tag === 'input') {
        picker = el as HTMLInputElement;
        picker.click = () => undefined;
      }
      return el;
    });
    try {
      render(
        <ToastProvider>
          <RadioPanel
            {...defaultProps}
            isConnected={false}
            capabilities={MESHCORE_CAPABILITIES}
            onImportMeshcoreDeviceBackup={onImportMeshcoreDeviceBackup}
          />
        </ToastProvider>,
      );
      await user.click(screen.getByRole('button', { name: 'Import Config JSON' }));
      expect(picker).toBeDefined();
      Object.defineProperty(picker, 'files', {
        value: [{ text: () => Promise.resolve(raw) }],
      });
      picker?.onchange?.(new Event('change'));

      await waitFor(() => {
        expect(persistPubSpy).toHaveBeenCalledWith(Uint8Array.from(publicKey));
      });
      expect(persistFullSpy).not.toHaveBeenCalled();
      expect(
        await screen.findByText(
          /Channel and contact lists need a connected radio: Not connected to radio/,
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Identity saved/)).not.toBeInTheDocument();
    } finally {
      createSpy.mockRestore();
      persistFullSpy.mockRestore();
      persistPubSpy.mockRestore();
    }
  });

  it('decodes a 64-hex public_key string before public-key persist', async () => {
    const user = userEvent.setup();
    const persistPubSpy = vi
      .spyOn(letsMeshJwt, 'tryPersistMeshcorePublicKeyFromRadio')
      .mockResolvedValue(true);
    const hex = '4852b69364572b52efa1b6bb3e6d0abed4f389a1cbfbb60a9bba2cce649caf0e';
    const expected = Uint8Array.from(hex.match(/.{2}/g)!.map((b) => Number.parseInt(b, 16)));
    const raw = JSON.stringify({
      name: 'HexPub',
      public_key: hex,
      contacts: [{ public_key: Array.from({ length: 32 }, (_, i) => 100 + i) }],
    });
    let picker: HTMLInputElement | undefined;

    const realCreate = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = realCreate(tag);
      if (tag === 'input') {
        picker = el as HTMLInputElement;
        picker.click = () => undefined;
      }
      return el;
    });
    try {
      render(
        <ToastProvider>
          <RadioPanel {...defaultProps} isConnected={false} capabilities={MESHCORE_CAPABILITIES} />
        </ToastProvider>,
      );
      await user.click(screen.getByRole('button', { name: 'Import Config JSON' }));
      expect(picker).toBeDefined();
      Object.defineProperty(picker, 'files', {
        value: [{ text: () => Promise.resolve(raw) }],
      });
      picker?.onchange?.(new Event('change'));

      await waitFor(() => {
        expect(persistPubSpy).toHaveBeenCalledWith(expected);
      });
    } finally {
      createSpy.mockRestore();
      persistPubSpy.mockRestore();
    }
  });
});

describe('RadioPanel MeshCom identity and device commands', () => {
  it('shows callsign / country / device commands and hides Meshtastic LoRa', async () => {
    const user = userEvent.setup();
    const deviceCommands = {
      available: true,
      transport: 'serial' as const,
      settings: null,
      run: vi.fn().mockResolvedValue({ command: '--help' }),
      settimeNow: vi.fn().mockResolvedValue({ command: '--settime' }),
      refreshSettings: vi.fn().mockResolvedValue(null),
    };
    const { container } = render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCOM_CAPABILITIES}
          onSetOwner={vi.fn().mockResolvedValue(undefined)}
          meshcomDeviceCommands={deviceCommands}
        />
      </ToastProvider>,
    );

    expect(screen.queryByRole('button', { name: /Apply LoRa/i })).not.toBeInTheDocument();
    expect(screen.getAllByText('Country Setting (--setctry)').length).toBeGreaterThan(0);
    expect(screen.getByText('Device Configuration')).toBeInTheDocument();
    // ICSSW command groups render as first-class Radio sections (not a buried CLI dump).
    expect(await screen.findByText('Display')).toBeInTheDocument();
    expect(screen.getByText('Position & time')).toBeInTheDocument();
    expect(screen.getByText('Network & Wi-Fi')).toBeInTheDocument();
    expect(screen.getByText('Bluetooth')).toBeInTheDocument();
    expect(screen.getByText('--setcall')).toBeInTheDocument();
    expect(screen.getByText('--btcode')).toBeInTheDocument();
    // Device setting sections start collapsed.
    for (const title of ['Clock', 'Display', 'Position & time', 'Network & Wi-Fi', 'Bluetooth']) {
      const details = [...document.querySelectorAll('details')].find((d) => {
        const span = d.querySelector(':scope > summary > span');
        return span?.textContent?.trim() === title;
      });
      expect(details, title).toBeDefined();
      expect(details!.open, title).toBe(false);
    }

    const userDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Device User / Identity';
    });
    expect(userDetails).toBeDefined();
    await user.click(userDetails!.querySelector('summary')!);
    expect(screen.getByLabelText(/Callsign/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Operator name/)).toBeInTheDocument();

    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('RadioPanel Meshtastic Short Name validation', () => {
  async function openDeviceUserSection(user: ReturnType<typeof userEvent.setup>) {
    const userDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Device User / Identity';
    });
    expect(userDetails).toBeDefined();
    await user.click(userDetails!.querySelector('summary')!);
    return userDetails!;
  }

  it('truncates two emojis to one in the Short Name field', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHTASTIC_CAPABILITIES}
          onSetOwner={vi.fn().mockResolvedValue(undefined)}
        />
      </ToastProvider>,
    );

    await openDeviceUserSection(user);
    const shortNameInput = screen.getByLabelText('Short Name');
    fireEvent.change(shortNameInput, { target: { value: '🐘👀' } });
    expect(shortNameInput).toHaveValue('🐘');
    const shortNameField = shortNameInput.closest('.space-y-1');
    expect(shortNameField).not.toBeNull();
    hydrateAxeThemeColors(shortNameField!);
    expect(await axe(shortNameField!)).toHaveNoViolations();
  });

  it('truncates the Long Name field to 24 UTF-8 bytes', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHTASTIC_CAPABILITIES}
          onSetOwner={vi.fn().mockResolvedValue(undefined)}
        />
      </ToastProvider>,
    );

    await openDeviceUserSection(user);
    const longNameInput = screen.getByLabelText('Long Name');
    fireEvent.change(longNameInput, { target: { value: `${'a'.repeat(22)}🐘` } });
    expect(longNameInput).toHaveValue('a'.repeat(22));
    expect(screen.getByText('Display name (max 24 UTF-8 bytes)')).toBeInTheDocument();
  });

  it('blocks owner apply when the device reports a legacy long name over 24 bytes', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHTASTIC_CAPABILITIES}
          onSetOwner={vi.fn().mockResolvedValue(undefined)}
          deviceOwner={{
            longName: 'Legacy node name longer than 24',
            shortName: 'LN',
            isLicensed: false,
          }}
        />
      </ToastProvider>,
    );

    await openDeviceUserSection(user);
    expect(await screen.findByText('Long Name must fit within 24 UTF-8 bytes')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply Device User / Identity' })).toBeDisabled();
  });

  it('calls onSetOwner with four ASCII Short Name characters', async () => {
    const user = userEvent.setup();
    const onSetOwner = vi.fn().mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHTASTIC_CAPABILITIES}
          onSetOwner={onSetOwner}
        />
      </ToastProvider>,
    );

    await openDeviceUserSection(user);
    fireEvent.change(screen.getByLabelText('Short Name'), { target: { value: 'ABCD' } });
    await user.click(screen.getByRole('button', { name: 'Apply Device User / Identity' }));

    await waitFor(() => {
      expect(onSetOwner).toHaveBeenCalledWith({
        longName: '',
        shortName: 'ABCD',
        isLicensed: false,
      });
    });
    const shortNameField = screen.getByLabelText('Short Name').closest('.space-y-1');
    expect(shortNameField).not.toBeNull();
    hydrateAxeThemeColors(shortNameField!);
    expect(await axe(shortNameField!)).toHaveNoViolations();
  });

  it('does not render Short Name for Reticulum capabilities', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={RETICULUM_CAPABILITIES}
          onSetOwner={vi.fn().mockResolvedValue(undefined)}
        />
      </ToastProvider>,
    );

    await openDeviceUserSection(user);
    expect(screen.queryByLabelText('Short Name')).not.toBeInTheDocument();
    expect(screen.queryByText('Licensed (Ham Radio Operator)')).not.toBeInTheDocument();
    const longNameField = screen.getByLabelText('Long Name').closest('.space-y-1');
    expect(longNameField).not.toBeNull();
    hydrateAxeThemeColors(longNameField!);
    expect(await axe(longNameField!)).toHaveNoViolations();
  });

  it('does not suppress GPS when Client Mute role apply fails', async () => {
    const user = userEvent.setup();
    const onSetConfig = vi.fn().mockRejectedValue(new Error('apply rejected'));
    const onCommit = vi.fn().mockResolvedValue(undefined);
    const onSetModuleConfig = vi.fn().mockResolvedValue(undefined);

    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          onSetConfig={onSetConfig}
          onCommit={onCommit}
          onSetModuleConfig={onSetModuleConfig}
          meshtasticConfigSlices={{ device: { role: 0 }, position: { gpsMode: 1 } }}
          moduleConfigs={{ mqtt: { mapReportingEnabled: true } }}
        />
      </ToastProvider>,
    );

    const deviceDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Device Role';
    });
    expect(deviceDetails).toBeDefined();
    await user.click(deviceDetails!.querySelector('summary')!);

    const roleSelect = within(deviceDetails!).getAllByRole('combobox')[0];
    fireEvent.change(roleSelect, { target: { value: '1' } });
    await user.click(screen.getByRole('button', { name: 'Apply Device Role' }));

    await waitFor(() => {
      expect(onSetConfig).toHaveBeenCalled();
    });
    expect(onSetModuleConfig).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe('RadioPanel remote target safeguards', () => {
  it('disables Device apply until device config slice is hydrated', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel {...defaultProps} isConnected meshtasticConfigSlices={{}} />
      </ToastProvider>,
    );

    const deviceDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Device Role';
    });
    expect(deviceDetails).toBeDefined();
    await user.click(deviceDetails!.querySelector('summary')!);

    expect(
      screen.getByText('Waiting for Device Role settings from the device…'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply Device Role' })).toBeDisabled();
  });

  it('disables LoRa apply when a remote target is ready but LoRa config was not fetched', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          configTarget={{
            mode: 'remote',
            nodeNum: 0x12345678,
            isReady: true,
            isLoading: false,
          }}
          meshtasticLoraConfig={null}
        />
      </ToastProvider>,
    );

    const loraDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'LoRa / Radio';
    });
    expect(loraDetails).toBeTruthy();
    await user.click(loraDetails!.querySelector('summary')!);

    expect(screen.getByRole('button', { name: 'Apply LoRa / Radio' })).toBeDisabled();
  });

  it('disables local LoRa apply until the LoRa slice is hydrated', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          meshtasticConfigSlices={{ device: { role: 0 } }}
        />
      </ToastProvider>,
    );

    const loraDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'LoRa / Radio';
    });
    expect(loraDetails).toBeTruthy();
    await user.click(loraDetails!.querySelector('summary')!);

    expect(
      screen.getByText('Waiting for LoRa / Radio settings from the device…'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply LoRa / Radio' })).toBeDisabled();
  });

  it('keeps device-only LoRa fields when applying after hydration', async () => {
    const user = userEvent.setup();
    const onSetConfig = vi.fn().mockResolvedValue(undefined);
    const onCommit = vi.fn().mockResolvedValue(undefined);
    const deviceLora = {
      region: 3,
      modemPreset: 9,
      usePreset: true,
      hopLimit: 3,
      frequencyOffset: 0.012,
      ignoreIncoming: [0x1234],
      femLnaMode: 1,
      serialHalOnly: true,
    };
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          onSetConfig={onSetConfig}
          onCommit={onCommit}
          meshtasticLoraConfig={deviceLora}
          meshtasticConfigSlices={{ lora: deviceLora }}
        />
      </ToastProvider>,
    );

    const loraDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'LoRa / Radio';
    });
    await user.click(loraDetails!.querySelector('summary')!);
    const apply = screen.getByRole('button', { name: 'Apply LoRa / Radio' });
    expect(apply).toBeEnabled();
    await user.click(apply);

    await waitFor(() => {
      expect(onSetConfig).toHaveBeenCalled();
    });
    const sent = (
      onSetConfig.mock.calls[0][0] as {
        payloadVariant: { value: Record<string, unknown> };
      }
    ).payloadVariant.value;
    expect(sent).toMatchObject({
      region: 3,
      modemPreset: 9,
      frequencyOffset: 0.012,
      ignoreIncoming: [0x1234],
      femLnaMode: 1,
      serialHalOnly: true,
    });
  });

  it('writes the real smart-position field and 2.8 position/device extras', async () => {
    const user = userEvent.setup();
    const onSetConfig = vi.fn().mockResolvedValue(undefined);
    const position = {
      positionBroadcastSecs: 900,
      positionBroadcastSmartEnabled: true,
      positionFlags: 1,
      rxGpio: 34,
    };
    const device = { role: 0, buzzerMode: 0 };
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHTASTIC_CAPABILITIES}
          onSetConfig={onSetConfig}
          onCommit={vi.fn().mockResolvedValue(undefined)}
          meshtasticConfigSlices={{ position, device }}
        />
      </ToastProvider>,
    );

    const openSection = async (title: string) => {
      const details = [...document.querySelectorAll('details')].find(
        (d) => d.querySelector(':scope > summary > span')?.textContent?.trim() === title,
      );
      await user.click(details!.querySelector('summary')!);
      return details!;
    };

    const positionDetails = await openSection('Position / GPS');
    await user.click(within(positionDetails).getByRole('checkbox', { name: 'Heading' }));
    await user.click(screen.getByRole('button', { name: 'Apply Position / GPS' }));
    await waitFor(() => {
      expect(onSetConfig).toHaveBeenCalledTimes(1);
    });
    expect(onSetConfig.mock.calls[0][0]).toMatchObject({
      payloadVariant: {
        case: 'position',
        value: { positionBroadcastSmartEnabled: true, positionFlags: 1 | 256, rxGpio: 34 },
      },
    });
    expect(
      (onSetConfig.mock.calls[0][0] as { payloadVariant: { value: object } }).payloadVariant.value,
    ).not.toHaveProperty('smartPositionEnabled');

    await openSection('Device Role');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Buzzer mode' }), 'Silent');
    await user.click(screen.getByRole('button', { name: 'Apply Device Role' }));
    await waitFor(() => {
      expect(onSetConfig).toHaveBeenCalledTimes(2);
    });
    expect(onSetConfig.mock.calls[1][0]).toMatchObject({
      payloadVariant: { case: 'device', value: { buzzerMode: 1 } },
    });
  });

  it('blocks a network apply with an invalid static IP', async () => {
    const user = userEvent.setup();
    const onSetConfig = vi.fn().mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHTASTIC_CAPABILITIES}
          onSetConfig={onSetConfig}
          onCommit={vi.fn().mockResolvedValue(undefined)}
          meshtasticConfigSlices={{ network: { wifiEnabled: true, addressMode: 1 } }}
        />
      </ToastProvider>,
    );
    const details = [...document.querySelectorAll('details')].find((d) =>
      d.querySelector(':scope > summary > span')?.textContent?.includes('WiFi'),
    );
    await user.click(details!.querySelector('summary')!);
    await user.type(within(details!).getByRole('textbox', { name: 'IP address' }), '10.1');
    await user.click(within(details!).getByRole('button', { name: /^Apply / }));
    expect(onSetConfig).not.toHaveBeenCalled();
    expect(within(details!).getAllByText(/before applying/).length).toBeGreaterThan(0);
  });

  it('does not apply LoRa from a leftover slice when live LoRa config is absent', async () => {
    const user = userEvent.setup();
    const onSetConfig = vi.fn().mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          onSetConfig={onSetConfig}
          onCommit={vi.fn().mockResolvedValue(undefined)}
          meshtasticLoraConfig={null}
          meshtasticConfigSlices={{
            lora: { region: 9, modemPreset: 3, usePreset: true, hopLimit: 7 },
          }}
        />
      </ToastProvider>,
    );

    const loraDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'LoRa / Radio';
    });
    expect(loraDetails).toBeTruthy();
    await user.click(loraDetails!.querySelector('summary')!);

    expect(
      screen.getByText('Waiting for LoRa / Radio settings from the device…'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply LoRa / Radio' })).toBeDisabled();
    expect(onSetConfig).not.toHaveBeenCalled();
  });

  it('disables Position apply until position config slice is hydrated', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          meshtasticConfigSlices={{ device: { role: 0 } }}
        />
      </ToastProvider>,
    );

    const positionDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Position / GPS';
    });
    expect(positionDetails).toBeDefined();
    await user.click(positionDetails!.querySelector('summary')!);

    expect(
      screen.getByText('Waiting for Position / GPS settings from the device…'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply Position / GPS' })).toBeDisabled();
  });

  it('disables WiFi apply until network config slice is hydrated', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          meshtasticConfigSlices={{ device: { role: 0 } }}
        />
      </ToastProvider>,
    );

    const networkDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'WiFi / Network';
    });
    expect(networkDetails).toBeDefined();
    await user.click(networkDetails!.querySelector('summary')!);

    expect(
      screen.getByText('Waiting for WiFi / Network settings from the device…'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply WiFi / Network' })).toBeDisabled();
  });
});

describe('RadioPanel position without an answer from the radio', () => {
  it.each([
    { link: 'closed', hasRadio: false, toasts: 0 },
    { link: 'still open', hasRadio: true, toasts: 1 },
  ])('shows $toasts error toasts when the link is $link', async ({ hasRadio, toasts }) => {
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify({ shareMyLocation: true }));
    registerMeshtasticSession({ hasRadio: () => hasRadio } as never);
    const user = userEvent.setup();
    const onSendPositionToDevice = vi
      .fn()
      .mockRejectedValue({ id: 1, error: Mesh.Routing_Error.TIMEOUT });
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHTASTIC_CAPABILITIES}
          meshtasticConfigSlices={{ position: { fixedPosition: true } }}
          onSendPositionToDevice={onSendPositionToDevice}
        />
      </ToastProvider>,
    );
    const positionDetails = [...document.querySelectorAll('details')].find((details) =>
      details.textContent?.includes('Position / GPS'),
    );
    await user.click(positionDetails!.querySelector('summary')!);
    await user.type(screen.getByLabelText('Latitude'), '40');
    await user.type(screen.getByLabelText('Longitude'), '-104');
    await user.click(screen.getByRole('button', { name: 'Send Position to Device' }));

    expect(onSendPositionToDevice).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.queryAllByText(/^Failed: /)).toHaveLength(toasts);
    });
    registerMeshtasticSession(null);
  });
});

describe('RadioPanel MeshCore advert position synchronization', () => {
  it('hydrates, preserves dirty edits, and resumes syncing after a successful send', async () => {
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify({ shareMyLocation: true }));
    const user = userEvent.setup();
    const onSendPositionToDevice = vi.fn().mockResolvedValue(undefined);
    const renderPanel = (selfInfo: MeshCoreSelfInfo) => (
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          meshcoreSelfInfo={selfInfo}
          onSendPositionToDevice={onSendPositionToDevice}
        />
      </ToastProvider>
    );
    const { rerender } = render(renderPanel(meshcoreSelfInfo(39_000_000, -105_000_000)));
    const positionDetails = [...document.querySelectorAll('details')].find((details) =>
      details.textContent?.includes('Position / GPS'),
    );
    expect(positionDetails).toBeDefined();
    await user.click(positionDetails!.querySelector('summary')!);

    const latitude = screen.getByLabelText('Latitude');
    const longitude = screen.getByLabelText('Longitude');
    await waitFor(() => {
      expect(latitude).toHaveValue('39');
      expect(longitude).toHaveValue('-105');
    });

    await user.clear(latitude);
    await user.type(latitude, '40');
    await user.clear(longitude);
    await user.type(longitude, '-104');
    rerender(renderPanel(meshcoreSelfInfo(41_000_000, -103_000_000)));
    expect(latitude).toHaveValue('40');
    expect(longitude).toHaveValue('-104');

    await user.click(screen.getByRole('button', { name: 'Send Position to Device' }));
    await waitFor(() => {
      expect(onSendPositionToDevice).toHaveBeenCalledWith(40, -104, 0);
    });
    rerender(renderPanel(meshcoreSelfInfo(42_000_000, -102_000_000)));
    await waitFor(() => {
      expect(latitude).toHaveValue('42');
      expect(longitude).toHaveValue('-102');
    });
  });
});

describe('RadioPanel apply status placement', () => {
  it('reports the apply result inside the applied section, not at the panel bottom', async () => {
    const user = userEvent.setup();
    const onSetOwner = vi.fn().mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          onSetOwner={onSetOwner}
          deviceOwner={{ longName: 'Node', shortName: '', isLicensed: false }}
        />
      </ToastProvider>,
    );

    const userDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Device User / Identity';
    });
    expect(userDetails).toBeDefined();
    await user.click(userDetails!.querySelector('summary')!);

    await user.click(screen.getByRole('button', { name: 'Apply Device User / Identity' }));

    const statusEl = await waitFor(() => {
      const el = userDetails!.querySelector('[role="status"]');
      expect(el).toBeTruthy();
      return el!;
    });
    expect(userDetails!.contains(statusEl)).toBe(true);
  });

  it('reports a Meshtastic applyConfig result inside its own section', async () => {
    const user = userEvent.setup();
    const onSetConfig = vi.fn().mockResolvedValue(undefined);
    const onCommit = vi.fn().mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          onSetConfig={onSetConfig}
          onCommit={onCommit}
          meshtasticConfigSlices={{
            device: { role: 0 },
            bluetooth: { enabled: true, mode: 1, fixedPin: 123456 },
          }}
        />
      </ToastProvider>,
    );

    const findSection = (title: string) =>
      [...document.querySelectorAll('details')].find((d) => {
        const span = d.querySelector(':scope > summary > span');
        return span?.textContent?.trim() === title;
      });
    const deviceDetails = findSection('Device Role');
    const bluetoothDetails = findSection('Bluetooth');
    expect(deviceDetails).toBeDefined();
    expect(bluetoothDetails).toBeDefined();
    await user.click(deviceDetails!.querySelector('summary')!);
    await user.click(bluetoothDetails!.querySelector('summary')!);

    await user.click(screen.getByRole('button', { name: 'Apply Device Role' }));

    await waitFor(() => {
      expect(onCommit).toHaveBeenCalled();
    });
    const statusEl = await waitFor(() => {
      const el = deviceDetails!.querySelector('[role="status"]');
      expect(el).toBeTruthy();
      return el!;
    });
    expect(deviceDetails!.contains(statusEl)).toBe(true);
    expect(bluetoothDetails!.contains(statusEl)).toBe(false);
    // Styling comes from the reported outcome, not from matching English message text.
    await waitFor(() => {
      expect(statusEl.className).toContain('bg-brand-green/10');
    });
  });

  it('keeps a section status out of other sections', async () => {
    const user = userEvent.setup();
    const onSetOwner = vi.fn().mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          onApplyLoraParams={vi.fn().mockResolvedValue(undefined)}
          loraConfig={{ freq: 915_000_000, bw: 125_000, sf: 12, cr: 5, txPower: 20 }}
          onSetOwner={onSetOwner}
          deviceOwner={{ longName: 'Node', shortName: '', isLicensed: false }}
        />
      </ToastProvider>,
    );

    const findSection = (title: string) =>
      [...document.querySelectorAll('details')].find((d) => {
        const span = d.querySelector(':scope > summary > span');
        return span?.textContent?.trim() === title;
      });
    const userDetails = findSection('Device User / Identity');
    const loraDetails = findSection('LoRa / Radio');
    expect(userDetails).toBeDefined();
    expect(loraDetails).toBeDefined();
    await user.click(userDetails!.querySelector('summary')!);
    await user.click(loraDetails!.querySelector('summary')!);

    await user.click(screen.getByRole('button', { name: 'Apply Device User / Identity' }));

    const statusEl = await waitFor(() => {
      const el = userDetails!.querySelector('[role="status"]');
      expect(el).toBeTruthy();
      return el!;
    });
    expect(userDetails!.contains(statusEl)).toBe(true);
    expect(loraDetails!.contains(statusEl)).toBe(false);
  });
});

describe('RadioPanel Meshtastic LoRa form synchronization', () => {
  it('keeps in-progress edits when the device re-pushes an unchanged config slice', async () => {
    const user = userEvent.setup();
    const renderPanel = (lora: Record<string, unknown>) => (
      <ToastProvider>
        <RadioPanel {...defaultProps} isConnected meshtasticConfigSlices={{ lora }} />
      </ToastProvider>
    );
    const deviceLora = { region: 1, modemPreset: 0, channelNum: 20, hopLimit: 3 };
    const { rerender } = render(renderPanel(deviceLora));
    const loraDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'LoRa / Radio';
    });
    expect(loraDetails).toBeDefined();
    await user.click(loraDetails!.querySelector('summary')!);

    // ConfigNumber renders its label as plain text beside the input.
    const channelNumberField = screen.getByText('Channel Number').closest('div')!.parentElement!;
    const frequencySlot = channelNumberField.querySelector('input')!;
    await waitFor(() => {
      expect(frequencySlot).toHaveValue(20);
    });

    fireEvent.change(frequencySlot, { target: { value: '5' } });
    expect(frequencySlot).toHaveValue(5);

    // Radio re-sends the same config (new object, identical content).
    rerender(renderPanel({ ...deviceLora }));
    expect(frequencySlot).toHaveValue(5);

    // A genuine device change still hydrates the form.
    rerender(renderPanel({ ...deviceLora, channelNum: 31 }));
    await waitFor(() => {
      expect(frequencySlot).toHaveValue(31);
    });
  });
});

describe('RadioPanel modem preset capability gate', () => {
  async function openLora(capabilities: typeof MESHTASTIC_CAPABILITIES) {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel {...defaultProps} isConnected capabilities={capabilities} />
      </ToastProvider>,
    );
    const loraDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'LoRa / Radio';
    });
    await user.click(loraDetails!.querySelector('summary')!);
  }

  it('shows the preset toggle and select when hasModemPresets is true', async () => {
    await openLora(MESHTASTIC_CAPABILITIES);
    expect(screen.getByText('Use modem preset')).toBeInTheDocument();
    expect(screen.getByText('Modem Preset')).toBeInTheDocument();
  });

  it('hides presets and shows manual RF params when hasModemPresets is false', async () => {
    await openLora({ ...MESHTASTIC_CAPABILITIES, hasModemPresets: false });
    expect(screen.queryByText('Use modem preset')).not.toBeInTheDocument();
    expect(screen.queryByText('Modem Preset')).not.toBeInTheDocument();
    expect(screen.getByText('Bandwidth')).toBeInTheDocument();
  });
});

describe('RadioPanel Meshtastic 2.8 LoRa options', () => {
  async function openLora(
    lora: Record<string, unknown>,
    extraSlices: Record<string, unknown> = {},
    liveConfig = false,
  ) {
    const user = userEvent.setup();
    const view = render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHTASTIC_CAPABILITIES}
          meshtasticLoraConfig={liveConfig ? (lora as MeshtasticLoraConfig) : null}
          meshtasticConfigSlices={{ lora, ...extraSlices }}
        />
      </ToastProvider>,
    );
    const loraDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'LoRa / Radio';
    });
    await user.click(loraDetails!.querySelector('summary')!);
    return { user, view };
  }
  const selectFor = (anchor: string) =>
    document.querySelector<HTMLSelectElement>(`[data-setting-anchor="${anchor}"] select`)!;
  const optionValues = (select: HTMLSelectElement) =>
    [...select.options].map((o) => Number(o.value));

  const regionPresets = {
    groups: [
      { presets: [0, 9], defaultPreset: 0, licensedOnly: false },
      { presets: [14, 15], defaultPreset: 14, licensedOnly: true },
    ],
    regionGroups: [
      { region: 1, groupIndex: 0 },
      { region: 28, groupIndex: 1 },
    ],
  };

  it('offers SF5..SF12 and wire-coded narrow bandwidths in custom mode', async () => {
    await openLora({ region: 1, usePreset: false, bandwidth: 62, spreadFactor: 5 });
    const sf = selectFor('radio.lora.spreadFactor');
    expect(optionValues(sf)).toEqual([5, 6, 7, 8, 9, 10, 11, 12]);
    expect(sf.value).toBe('5');
    const bw = selectFor('radio.lora.bandwidth');
    expect(optionValues(bw)).toContain(21);
    expect(bw.value).toBe('62');
    expect(bw.selectedOptions[0]?.textContent).toBe('62.5 kHz');
  });

  it('shows an Unknown option when the device value is outside the schema list', async () => {
    await openLora({ region: 1, usePreset: false, bandwidth: 1600, spreadFactor: 11 });
    const bw = selectFor('radio.lora.bandwidth');
    expect(bw.value).toBe('1600');
    expect(bw.selectedOptions[0]?.textContent).toBe('Unknown (1600)');
    const field = bw.closest('[data-setting-anchor]')!;
    hydrateAxeThemeColors(field);
    expect(await axe(field)).toHaveNoViolations();
  });

  it('restricts presets to the device region map and marks licensed-only regions', async () => {
    const { user } = await openLora(
      { region: 1, modemPreset: 0, usePreset: true },
      { regionPresets },
      true,
    );
    expect(optionValues(selectFor('radio.lora.modemPreset'))).toEqual([0, 9]);
    const region = selectFor('radio.lora.region');
    expect([...region.options].find((o) => o.value === '28')?.textContent).toContain(
      '(licensed only)',
    );

    await user.selectOptions(region, '28');
    const preset = selectFor('radio.lora.modemPreset');
    expect(preset.value).toBe('14');
    expect(optionValues(preset)).toEqual([14, 15]);
  });

  it('does not restrict presets when the device sends no region map', async () => {
    await openLora({ region: 1, modemPreset: 0, usePreset: true });
    expect(optionValues(selectFor('radio.lora.modemPreset')).length).toBeGreaterThan(10);
  });
});

describe('RadioPanel MeshCore LoRa form synchronization', () => {
  it('keeps in-progress edits when an unchanged loraConfig object is re-supplied', async () => {
    const user = userEvent.setup();
    const renderPanel = (loraConfig: {
      freq: number;
      bw: number;
      sf: number;
      cr: number;
      txPower: number;
    }) => (
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          onApplyLoraParams={vi.fn().mockResolvedValue(undefined)}
          loraConfig={loraConfig}
        />
      </ToastProvider>
    );
    const deviceParams = { freq: 869_618_000, bw: 62_500, sf: 8, cr: 5, txPower: 10 };
    const { rerender } = render(renderPanel(deviceParams));
    const loraDetails = [...document.querySelectorAll('details')].find((details) =>
      details.textContent?.includes('LoRa / Radio'),
    );
    expect(loraDetails).toBeDefined();
    await user.click(loraDetails!.querySelector('summary')!);

    const frequency = screen.getByLabelText('Frequency (MHz)');
    await waitFor(() => {
      expect(frequency).toHaveValue('869.618');
    });

    fireEvent.change(frequency, { target: { value: '910.525' } });
    expect(frequency).toHaveValue('910.525');

    // New object identity, identical device values (e.g. an unrelated parent re-render).
    rerender(renderPanel({ ...deviceParams }));
    expect(frequency).toHaveValue('910.525');

    // A genuine device change still hydrates the form.
    rerender(renderPanel({ ...deviceParams, freq: 906_875_000 }));
    await waitFor(() => {
      expect(frequency).toHaveValue('906.875');
    });

    // ...including over a partial value that is still being typed.
    fireEvent.change(frequency, { target: { value: '9' } });
    expect(frequency).toHaveValue('9');
    rerender(renderPanel({ ...deviceParams, freq: 915_000_000 }));
    await waitFor(() => {
      expect(frequency).toHaveValue('915.000');
    });
  });

  /** Opens LoRa on radio A; show(keyByte, identityId) swaps the radio (null = link dropped). */
  async function openMeshcoreRadio(
    onApplyLoraParams: ComponentProps<typeof RadioPanel>['onApplyLoraParams'],
  ) {
    const user = userEvent.setup();
    const deviceParams = { freq: 869_618_000, bw: 62_500, sf: 8, cr: 5, txPower: 10 };
    const renderPanel = (keyByte: number | null, identityId: string) => (
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected={keyByte != null}
          capabilities={MESHCORE_CAPABILITIES}
          onApplyLoraParams={onApplyLoraParams}
          identityId={identityId}
          loraConfig={keyByte == null ? undefined : { ...deviceParams }}
          meshcoreSelfInfo={
            keyByte == null
              ? null
              : { ...meshcoreSelfInfo(0, 0), publicKey: new Uint8Array(32).fill(keyByte) }
          }
        />
      </ToastProvider>
    );
    const { rerender } = render(renderPanel(0xa1, 'meshcore-radio-a'));
    const loraDetails = [...document.querySelectorAll('details')].find((details) =>
      details.textContent?.includes('LoRa / Radio'),
    );
    await user.click(loraDetails!.querySelector('summary')!);
    const frequency = screen.getByLabelText<HTMLInputElement>('Frequency (MHz)');
    await waitFor(() => {
      expect(frequency).toHaveValue('869.618');
    });
    const show = (keyByte: number | null, identityId: string) => {
      rerender(renderPanel(keyByte, identityId));
    };
    return { user, frequency, show };
  }

  it('drops an invalid frequency draft when another radio reports the same LoRa values', async () => {
    const onApplyLoraParams = vi.fn().mockResolvedValue(undefined);
    const { user, frequency, show } = await openMeshcoreRadio(onApplyLoraParams);

    await user.tripleClick(frequency);
    await user.keyboard('9');
    await user.tab();
    expect(screen.getByText(rangeMessage)).toBeVisible();

    // Same LoRa values, different radio: the field shows that radio's frequency again.
    show(0xb2, 'meshcore-radio-b');
    await waitFor(() => {
      expect(frequency).toHaveValue('869.618');
    });
    expect(screen.queryByText(rangeMessage)).toBeNull();
    expect(frequency).not.toHaveAttribute('aria-invalid', 'true');

    await user.click(screen.getByRole('button', { name: 'Apply LoRa / Radio' }));
    await waitFor(() => {
      expect(onApplyLoraParams).toHaveBeenCalledWith(
        expect.objectContaining({ freq: 869_618_000 }),
      );
    });
  });

  it('keeps a frequency draft through a link drop and reconnect to the same radio', async () => {
    const { user, frequency, show } = await openMeshcoreRadio(vi.fn().mockResolvedValue(undefined));

    await user.tripleClick(frequency);
    await user.keyboard('910.525');

    // The link drops (no self info, identity falls back to the offline bucket), then returns.
    show(null, 'meshcore-offline');
    show(0xa1, 'meshcore-offline');
    show(0xa1, 'meshcore-radio-a');
    expect(frequency).toHaveValue('910.525');
  });

  async function openMeshcoreLora(onApplyLoraParams = vi.fn().mockResolvedValue(undefined)) {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          onApplyLoraParams={onApplyLoraParams}
          loraConfig={{ freq: 869_618_000, bw: 62_500, sf: 8, cr: 5, txPower: 10 }}
        />
      </ToastProvider>,
    );
    const loraDetails = [...document.querySelectorAll('details')].find((details) =>
      details.textContent?.includes('LoRa / Radio'),
    );
    await user.click(loraDetails!.querySelector('summary')!);
    const frequency = screen.getByLabelText<HTMLInputElement>('Frequency (MHz)');
    await waitFor(() => {
      expect(frequency).toHaveValue('869.618');
    });
    return { user, frequency, onApplyLoraParams };
  }

  const rangeMessage = 'Enter a frequency between 150 and 2500 MHz.';

  it('shows each typed character of a frequency instead of reformatting it', async () => {
    const { user, frequency } = await openMeshcoreLora();

    await user.tripleClick(frequency);
    await user.keyboard('9');
    expect(frequency.value).toBe('9');
    await user.keyboard('1');
    expect(frequency.value).toBe('91');
    await user.keyboard('0.525');
    expect(frequency.value).toBe('910.525');

    await user.keyboard(
      '{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}',
    );
    expect(frequency.value).toBe('');
  });

  it('formats a valid frequency on blur and keeps an invalid one visible with a message', async () => {
    const { user, frequency } = await openMeshcoreLora();

    await user.tripleClick(frequency);
    await user.keyboard('910.5');
    expect(screen.queryByText(rangeMessage)).toBeNull();
    await user.tab();
    expect(frequency.value).toBe('910.500');
    expect(frequency).not.toHaveAttribute('aria-invalid', 'true');

    await user.tripleClick(frequency);
    await user.keyboard('9');
    // No message while the value may still be on its way to a valid one.
    expect(screen.queryByText(rangeMessage)).toBeNull();
    await user.tab();
    expect(frequency.value).toBe('9');
    expect(frequency).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(rangeMessage)).toBeVisible();

    await user.tripleClick(frequency);
    await user.keyboard('{Backspace}');
    await user.tab();
    expect(frequency.value).toBe('');
    expect(frequency).toHaveAttribute('aria-invalid', 'true');

    // Typing a valid value clears the message straight away.
    await user.click(frequency);
    await user.keyboard('915');
    expect(screen.queryByText(rangeMessage)).toBeNull();
    expect(frequency).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('applies the typed frequency and refuses one outside 150-2500 MHz', async () => {
    const { user, frequency, onApplyLoraParams } = await openMeshcoreLora();
    const apply = screen.getByRole('button', { name: 'Apply LoRa / Radio' });

    await user.tripleClick(frequency);
    await user.keyboard('9');
    await user.click(apply);
    expect(onApplyLoraParams).not.toHaveBeenCalled();
    expect(screen.getByText(rangeMessage)).toBeVisible();
    expect(frequency).toHaveAttribute('aria-invalid', 'true');
    expect(frequency).toHaveFocus();

    await user.tripleClick(frequency);
    await user.keyboard('2500.001');
    await user.click(apply);
    expect(onApplyLoraParams).not.toHaveBeenCalled();

    for (const notPlainDecimal of ['9e2', '0x384', '-915', '915.5.1', '915 MHz']) {
      await user.tripleClick(frequency);
      await user.keyboard(notPlainDecimal);
      await user.click(apply);
      expect(onApplyLoraParams).not.toHaveBeenCalled();
      expect(frequency).toHaveValue(notPlainDecimal);
    }

    await user.tripleClick(frequency);
    await user.keyboard('910.525');
    await user.click(apply);
    await waitFor(() => {
      expect(onApplyLoraParams).toHaveBeenCalledWith(
        expect.objectContaining({ freq: 910_525_000 }),
      );
    });
    expect(frequency).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('shows the range message in place of the hint so Apply does not move', async () => {
    const { user, frequency } = await openMeshcoreLora();
    const hint = 'Operating frequency. Check local regulations.';
    expect(screen.getByText(hint)).toBeVisible();

    await user.tripleClick(frequency);
    await user.keyboard('9');
    await user.tab();
    expect(screen.getByText(rangeMessage)).toBeVisible();
    expect(screen.queryByText(hint)).toBeNull();

    await user.tripleClick(frequency);
    await user.keyboard('915');
    expect(screen.getByText(hint)).toBeVisible();
    expect(screen.queryByText(rangeMessage)).toBeNull();
  });

  it('a refused Apply removes the earlier success status', async () => {
    const { user, frequency, onApplyLoraParams } = await openMeshcoreLora();
    const apply = screen.getByRole('button', { name: 'Apply LoRa / Radio' });
    const success = 'LoRa settings applied successfully!';

    await user.click(apply);
    expect(await screen.findByText(success)).toBeVisible();

    await user.tripleClick(frequency);
    await user.keyboard('9');
    await user.click(apply);
    expect(onApplyLoraParams).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(success)).toBeNull();
    expect(screen.getByText(rangeMessage)).toBeVisible();
  });

  it('accepts the firmware range edges, 2.4 GHz and a decimal comma', async () => {
    const { user, frequency, onApplyLoraParams } = await openMeshcoreLora();
    const apply = screen.getByRole('button', { name: 'Apply LoRa / Radio' });

    for (const [typed, hz] of [
      ['150', 150_000_000],
      ['2500', 2_500_000_000],
      ['2425.5', 2_425_500_000],
      ['910,525', 910_525_000],
    ] as const) {
      await user.tripleClick(frequency);
      await user.keyboard(typed);
      await user.click(apply);
      await waitFor(() => {
        expect(onApplyLoraParams).toHaveBeenLastCalledWith(expect.objectContaining({ freq: hz }));
      });
    }
  });

  it('rounds to whole kHz so the shown frequency is the one the radio gets', async () => {
    const { user, frequency, onApplyLoraParams } = await openMeshcoreLora();
    const apply = screen.getByRole('button', { name: 'Apply LoRa / Radio' });

    // Half-kHz remainder: the radio takes kHz, so the field must show the same rounded kHz.
    await user.tripleClick(frequency);
    await user.keyboard('910.5255');
    await user.click(apply);
    await waitFor(() => {
      expect(onApplyLoraParams).toHaveBeenLastCalledWith(
        expect.objectContaining({ freq: 910_526_000 }),
      );
    });
    expect(frequency).toHaveValue('910.526');

    await user.tripleClick(frequency);
    await user.keyboard('433.0004');
    await user.tab();
    expect(frequency).toHaveValue('433.000');
  });

  it('TX Power apply sends the last valid frequency while the field holds an invalid one', async () => {
    const { user, frequency, onApplyLoraParams } = await openMeshcoreLora();

    await user.tripleClick(frequency);
    await user.keyboard('9');
    await user.click(screen.getByRole('button', { name: 'Apply TX Power' }));
    await waitFor(() => {
      expect(onApplyLoraParams).toHaveBeenCalledWith(
        expect.objectContaining({ freq: 869_618_000 }),
      );
    });
  });

  it('keeps an in-progress name edit when an unchanged deviceOwner object is re-supplied', async () => {
    const user = userEvent.setup();
    const renderPanel = (deviceOwner: {
      longName: string;
      shortName: string;
      isLicensed: boolean;
    }) => (
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          deviceOwner={deviceOwner}
        />
      </ToastProvider>
    );
    const owner = { longName: 'Device Name', shortName: '', isLicensed: false };
    const { rerender } = render(renderPanel(owner));

    const nameInput = screen.getByLabelText('Name');
    await waitFor(() => {
      expect(nameInput).toHaveValue('Device Name');
    });

    await user.clear(nameInput);
    await user.type(nameInput, 'My New Name');

    rerender(renderPanel({ ...owner }));
    expect(nameInput).toHaveValue('My New Name');

    rerender(renderPanel({ ...owner, longName: 'Renamed On Device' }));
    await waitFor(() => {
      expect(nameInput).toHaveValue('Renamed On Device');
    });
  });
});

describe('RadioPanel Bluetooth fixed PIN display', () => {
  it('shows leading zeros when syncing fixedPin from device config', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          meshtasticConfigSlices={{
            bluetooth: { enabled: true, mode: 1, fixedPin: 12345 },
          }}
        />
      </ToastProvider>,
    );

    const bluetoothDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Bluetooth';
    });
    expect(bluetoothDetails).toBeDefined();
    await user.click(bluetoothDetails!.querySelector('summary')!);

    const pinInput = screen.getByLabelText('Pairing PIN');
    expect(pinInput).toHaveValue('012345');
  });

  it('applies fixedPin as numeric wire value while preserving leading-zero display', async () => {
    const user = userEvent.setup();
    const onSetConfig = vi.fn().mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          onSetConfig={onSetConfig}
          meshtasticConfigSlices={{
            bluetooth: { enabled: true, mode: 1, fixedPin: 12345 },
          }}
        />
      </ToastProvider>,
    );

    const bluetoothDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Bluetooth';
    });
    expect(bluetoothDetails).toBeDefined();
    await user.click(bluetoothDetails!.querySelector('summary')!);
    await user.click(screen.getByRole('button', { name: 'Apply Bluetooth' }));

    await waitFor(() => {
      expect(onSetConfig).toHaveBeenCalled();
    });
    const payload = onSetConfig.mock.calls[0]?.[0] as {
      payloadVariant: { case: string; value: { fixedPin: number } };
    };
    expect(payload.payloadVariant.case).toBe('bluetooth');
    expect(payload.payloadVariant.value.fixedPin).toBe(12345);
  });

  it('masks the pairing PIN until the operator reveals it', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          meshtasticConfigSlices={{
            bluetooth: { enabled: true, mode: 1, fixedPin: 123456 },
          }}
        />
      </ToastProvider>,
    );

    const bluetoothDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Bluetooth';
    });
    expect(bluetoothDetails).toBeDefined();
    await user.click(bluetoothDetails!.querySelector('summary')!);

    // Protobufs 2.8.3 marks BluetoothConfig.fixed_pin sensitive: masked by default.
    const pinInput = screen.getByLabelText('Pairing PIN');
    expect(pinInput).toHaveAttribute('type', 'password');
    const row = pinInput.parentElement!;
    await user.click(within(row).getByRole('button', { name: 'Show' }));
    expect(pinInput).toHaveAttribute('type', 'text');
    expect(pinInput).toHaveValue('123456');
    await user.click(within(row).getByRole('button', { name: 'Hide' }));
    expect(pinInput).toHaveAttribute('type', 'password');
  });
});

describe('RadioPanel HelpTooltip coverage — channel edit form', () => {
  it('Key Size and Encryption Key have help tooltips once a channel slot is selected', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel {...defaultProps} />
      </ToastProvider>,
    );

    // Channel slot buttons have `text-left` class (unique to this list).
    // Click the Primary slot (index 0) to open the channel edit form.
    const primarySlot = screen
      .getAllByRole('button')
      .find((b) => b.classList.contains('text-left') && b.textContent?.includes('Primary'));
    expect(primarySlot).toBeTruthy();
    await user.click(primarySlot!);

    expect(hasTooltipNext('Key Size')).toBe(true);
    expect(hasTooltipNext('Encryption Key (base64)')).toBe(true);
  });

  it('masks the channel PSK until the operator reveals it', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          channelConfigs={[{ ...primaryChannelConfig, psk: new Uint8Array(16).fill(7) }]}
        />
      </ToastProvider>,
    );

    await openChannelsSection(user);
    const primarySlot = screen
      .getAllByRole('button')
      .find((b) => b.classList.contains('text-left') && b.textContent?.includes('Primary'));
    expect(primarySlot).toBeTruthy();
    await user.click(primarySlot!);

    // Protobufs 2.8.3 marks ChannelSettings.psk sensitive: masked by default.
    const pskInput = screen.getByLabelText('Encryption Key (base64)');
    expect(pskInput).toHaveAttribute('type', 'password');
    const row = pskInput.parentElement!;
    await user.click(within(row).getByRole('button', { name: 'Show' }));
    expect(pskInput).toHaveAttribute('type', 'text');
    await user.click(within(row).getByRole('button', { name: 'Hide' }));
    expect(pskInput).toHaveAttribute('type', 'password');
  });
});

describe('ConfigNumber NaN guard', () => {
  it('does not call onChange with NaN for invalid numeric input', () => {
    const onChange = vi.fn();
    render(
      <ToastProvider>
        <ConfigNumber label="Test num" value={42} onChange={onChange} disabled={false} />
      </ToastProvider>,
    );
    const input = document.querySelector('input[type="number"]')!;
    const samples = ['', 'abc', 'NaN', 'not-a-number', '1e999'];
    for (const value of samples) {
      fireEvent.change(input, { target: { value } });
    }
    expect(onChange.mock.calls.some(([v]) => Number.isNaN(v))).toBe(false);
  });
});

const primaryChannelConfig = {
  index: 0,
  role: MESHTASTIC_CHANNEL_ROLE.PRIMARY,
  name: 'Primary',
  psk: new Uint8Array([0x01]),
  uplinkEnabled: true,
  downlinkEnabled: false,
  positionPrecision: 0,
};

async function openChannelsSection(user: ReturnType<typeof userEvent.setup>) {
  const channelsDetails = [...document.querySelectorAll('details')].find((d) => {
    const span = d.querySelector(':scope > summary > span');
    return span?.textContent?.trim() === 'Channels';
  });
  expect(channelsDetails).toBeTruthy();
  await user.click(channelsDetails!.querySelector('summary')!);
}

describe('RadioPanel channel URL import/export', () => {
  it('keeps Meshtastic Add from QR above the channel list (parity with MeshCore)', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel {...defaultProps} isConnected channelConfigs={[primaryChannelConfig]} />
      </ToastProvider>,
    );
    await openChannelsSection(user);

    const qrHeading = screen.getByText('Add from QR');
    const primaryRow = screen.getByRole('button', { name: /Primary/i });
    const shareImport = screen.getByText('Share / import channel URL');
    expect(
      qrHeading.compareDocumentPosition(primaryRow) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      qrHeading.compareDocumentPosition(shareImport) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(document.querySelector('[data-setting-anchor="radio.channels.scanQr"]')).not.toBeNull();
  });

  it('fills the import URL when a Meshtastic channel QR is scanned at the top', async () => {
    const user = userEvent.setup();
    const { httpsUrl } = generateConfigUrl([primaryChannelConfig], undefined, {
      includeAll: false,
    });
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          channelConfigs={[primaryChannelConfig]}
          onApplyChannelSet={vi.fn().mockResolvedValue({ appliedCount: 1, skipped: [] })}
        />
      </ToastProvider>,
    );
    await openChannelsSection(user);

    window.dispatchEvent(new CustomEvent('mesh-client:meshtasticChannelUrl', { detail: httpsUrl }));
    await waitFor(() => {
      expect(screen.getByLabelText('Paste channel URL')).toHaveValue(httpsUrl);
    });
    await waitFor(() => {
      expect(screen.getByText('Replace channels')).toBeInTheDocument();
    });
  });

  it('generates export URL when connected', async () => {
    const user = userEvent.setup();
    const lora = { region: 1, modemPreset: 0, usePreset: true };
    const { httpsUrl } = generateConfigUrl([primaryChannelConfig], lora, {
      includeAll: true,
    });
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          channelConfigs={[primaryChannelConfig]}
          meshtasticLoraConfig={{ region: 1, modemPreset: 0, usePreset: true }}
        />
      </ToastProvider>,
    );
    await openChannelsSection(user);
    await user.click(screen.getByRole('button', { name: 'Generate link' }));
    expect(screen.getByLabelText('Web link (Android QR)')).toHaveValue(httpsUrl);
  });

  it('parses pasted URL and calls onApplyChannelSet after confirm', async () => {
    const user = userEvent.setup();
    const onApplyChannelSet = vi.fn().mockResolvedValue({ appliedCount: 1, skipped: [] });
    const { httpsUrl } = generateConfigUrl([primaryChannelConfig], undefined, {
      includeAll: false,
    });
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          channelConfigs={[primaryChannelConfig]}
          onApplyChannelSet={onApplyChannelSet}
        />
      </ToastProvider>,
    );
    await openChannelsSection(user);
    fireEvent.change(screen.getByLabelText('Paste channel URL'), {
      target: { value: httpsUrl },
    });
    await waitFor(() => {
      expect(screen.getByText('Replace channels')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'Apply to radio' }));
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApplyChannelSet).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'replace', settings: expect.any(Array) }),
      expect.objectContaining({ applyLora: true }),
    );
  });
});

describe('RadioPanel Device Configuration section group divider', () => {
  it('renders a Device Configuration heading that separates radio and device config groups', () => {
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          onApplyLoraParams={vi.fn().mockResolvedValue(undefined)}
          loraConfig={{ freq: 915_000_000, bw: 125_000, sf: 12, cr: 5, txPower: 20 }}
        />
      </ToastProvider>,
    );

    // The h3 divider heading must be present
    const headings = document.querySelectorAll('h3');
    const deviceConfigHeading = [...headings].find(
      (h) => h.textContent?.trim() === 'Device Configuration',
    );
    expect(deviceConfigHeading).toBeDefined();
  });

  it('Radio group sections appear before Device Configuration heading', () => {
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          onApplyLoraParams={vi.fn().mockResolvedValue(undefined)}
          loraConfig={{ freq: 915_000_000, bw: 125_000, sf: 12, cr: 5, txPower: 20 }}
        />
      </ToastProvider>,
    );

    const allElements = [...document.querySelectorAll('details summary span, h3')];
    const texts = allElements.map((el) => el.textContent?.trim());

    const loraIdx = texts.findIndex((t) => t === 'LoRa / Radio');
    const dividerIdx = texts.findIndex((t) => t === 'Device Configuration');
    const deviceRoleIdx = texts.findIndex((t) => t === 'Device Role');
    const bluetoothIdx = texts.findIndex((t) => t === 'Bluetooth');

    expect(loraIdx).toBeGreaterThanOrEqual(0);
    expect(dividerIdx).toBeGreaterThan(loraIdx);
    expect(deviceRoleIdx).toBeGreaterThan(dividerIdx);
    expect(bluetoothIdx).toBeGreaterThan(dividerIdx);
  });
});

describe('RadioPanel — Device Commands and Danger Zone removed', () => {
  it('does not render Device Commands or Danger Zone sections in RadioPanel', () => {
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          onApplyLoraParams={vi.fn().mockResolvedValue(undefined)}
          loraConfig={{ freq: 915_000_000, bw: 125_000, sf: 12, cr: 5, txPower: 20 }}
        />
      </ToastProvider>,
    );

    const headings = [...document.querySelectorAll('h3')];
    const deviceCmds = headings.find((h) => h.textContent?.includes('Device Commands'));
    const dangerZone = headings.find((h) => h.textContent?.includes('Danger Zone'));
    expect(deviceCmds).toBeUndefined();
    expect(dangerZone).toBeUndefined();
  });
});

describe('RadioPanel collapsible section consistency', () => {
  it('all details elements have group class for chevron animation', () => {
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          onApplyLoraParams={vi.fn().mockResolvedValue(undefined)}
          loraConfig={{ freq: 915_000_000, bw: 125_000, sf: 12, cr: 5, txPower: 20 }}
        />
      </ToastProvider>,
    );

    const details = document.querySelectorAll('details');
    expect(details.length).toBeGreaterThan(0);
    details.forEach((d) => {
      expect(d.classList.contains('group')).toBe(true);
    });
  });

  it('all summary elements contain SVG chevron for consistent dropdown marker', () => {
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          onApplyLoraParams={vi.fn().mockResolvedValue(undefined)}
          loraConfig={{ freq: 915_000_000, bw: 125_000, sf: 12, cr: 5, txPower: 20 }}
        />
      </ToastProvider>,
    );

    const summaries = document.querySelectorAll('summary');
    expect(summaries.length).toBeGreaterThan(0);
    summaries.forEach((s) => {
      const svg = s.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg?.classList.contains('group-open:rotate-180')).toBe(true);
    });
  });
});

describe('RadioPanel MeshCore Open wire and path hash', () => {
  beforeEach(() => {
    localStorage.removeItem('mesh-client:appSettings');
  });

  it('shows Open-wire and path-hash controls for MeshCore capabilities', () => {
    render(
      <ToastProvider>
        <RadioPanel {...defaultProps} capabilities={MESHCORE_CAPABILITIES} />
      </ToastProvider>,
    );
    expect(
      screen.getByRole('checkbox', { name: /Enable MeshCore Open compatibility/i }),
    ).not.toBeChecked();
    expect(screen.getByLabelText(/Default path hash size/i)).toHaveValue('0');
  });

  it('does not show Open-wire or path-hash without MeshCore capabilities', () => {
    render(
      <ToastProvider>
        <RadioPanel {...defaultProps} />
      </ToastProvider>,
    );
    expect(
      screen.queryByRole('checkbox', { name: /Enable MeshCore Open compatibility/i }),
    ).toBeNull();
    expect(screen.queryByLabelText(/Default path hash size/i)).toBeNull();
  });

  it('persists meshcoreOpenWireCompatEnabled to app settings', async () => {
    render(
      <ToastProvider>
        <RadioPanel {...defaultProps} capabilities={MESHCORE_CAPABILITIES} />
      </ToastProvider>,
    );
    const checkbox = screen.getByRole('checkbox', {
      name: /Enable MeshCore Open compatibility/i,
    });
    fireEvent.click(checkbox);
    await waitFor(() => {
      const raw = localStorage.getItem('mesh-client:appSettings');
      expect(raw).toContain('"meshcoreOpenWireCompatEnabled":true');
    });
  });

  it('persists meshcorePathHashMode when the user changes the dropdown', async () => {
    render(
      <ToastProvider>
        <RadioPanel {...defaultProps} capabilities={MESHCORE_CAPABILITIES} />
      </ToastProvider>,
    );
    const select = screen.getByLabelText(/Default path hash size/i);
    fireEvent.change(select, { target: { value: '1' } });
    await waitFor(() => {
      const raw = localStorage.getItem('mesh-client:appSettings');
      expect(raw).toContain('"meshcorePathHashMode":1');
    });
  });

  it('syncs dropdown from device-reported mode when user has not changed it', async () => {
    const { rerender } = render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          deviceReportedPathHashMode={null}
        />
      </ToastProvider>,
    );
    expect(screen.getByLabelText(/Default path hash size/i)).toHaveValue('0');

    rerender(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          deviceReportedPathHashMode={1}
        />
      </ToastProvider>,
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Default path hash size/i)).toHaveValue('1');
    });
  });

  it('applies path hash mode to the radio when connected', async () => {
    const onApplyMeshcorePathHashMode = vi.fn().mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          onApplyMeshcorePathHashMode={onApplyMeshcorePathHashMode}
        />
      </ToastProvider>,
    );
    fireEvent.change(screen.getByLabelText(/Default path hash size/i), {
      target: { value: '2' },
    });
    await waitFor(() => {
      expect(onApplyMeshcorePathHashMode).toHaveBeenCalledWith(2);
    });
  });

  it('MeshCore Open-wire / path-hash controls have no axe violations', async () => {
    const { container } = render(
      <ToastProvider>
        <RadioPanel {...defaultProps} capabilities={MESHCORE_CAPABILITIES} />
      </ToastProvider>,
    );
    expect(
      screen.getByRole('checkbox', { name: /Enable MeshCore Open compatibility/i }),
    ).toBeInTheDocument();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('RadioPanel MeshCore channel share QR placement', () => {
  async function openMeshcoreChannelsDetails(user: ReturnType<typeof userEvent.setup>) {
    const channelsDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Channels (MeshCore)';
    });
    expect(channelsDetails).toBeDefined();
    await user.click(channelsDetails!.querySelector('summary')!);
  }

  it('renders the share QR under the clicked channel row, not after the list', async () => {
    const user = userEvent.setup();
    const secretA = new Uint8Array(16).fill(0x11);
    const secretB = new Uint8Array(16).fill(0x22);
    const { container } = render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          meshcoreChannels={[
            { index: 0, name: 'Alpha', secret: secretA },
            { index: 1, name: 'Beta', secret: secretB },
          ]}
        />
      </ToastProvider>,
    );

    await openMeshcoreChannelsDetails(user);

    const alphaQrButton = screen.getByRole('button', {
      name: 'Show MeshCore channel QR for Alpha',
    });
    expect(alphaQrButton).toHaveAttribute('aria-expanded', 'false');
    await user.click(alphaQrButton);

    const qr = await screen.findByRole('img', {
      name: 'Show MeshCore channel QR for Alpha',
    });
    expect(alphaQrButton).toHaveAttribute('aria-expanded', 'true');

    const itemWrapper = qr.closest('.space-y-1');
    expect(itemWrapper).not.toBeNull();
    expect(itemWrapper!.textContent).toContain('Alpha');
    expect(itemWrapper!.textContent).not.toContain('Beta');

    const channelList = itemWrapper!.parentElement;
    expect(channelList).not.toBeNull();
    const items = [...channelList!.children].filter((el) => el.classList.contains('space-y-1'));
    expect(items).toHaveLength(2);
    expect(items[0]).toBe(itemWrapper);
    const betaItem = items[1];
    expect(betaItem).toBeDefined();
    expect(betaItem?.textContent).toContain('Beta');
    expect(betaItem?.querySelector('img')).toBeNull();

    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('scrolls the share QR into view and clears it after deleting the channel', async () => {
    const user = userEvent.setup();
    const secretA = new Uint8Array(16).fill(0x11);
    const secretB = new Uint8Array(16).fill(0x22);
    const onMeshcoreDeleteChannel = vi.fn().mockResolvedValue(undefined);
    const scrollIntoView = vi
      .spyOn(HTMLElement.prototype, 'scrollIntoView')
      .mockImplementation(() => {});

    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          meshcoreChannels={[
            { index: 0, name: 'Alpha', secret: secretA },
            { index: 1, name: 'Beta', secret: secretB },
          ]}
          onMeshcoreDeleteChannel={onMeshcoreDeleteChannel}
        />
      </ToastProvider>,
    );

    await openMeshcoreChannelsDetails(user);

    scrollIntoView.mockClear();
    await user.click(screen.getByRole('button', { name: 'Show MeshCore channel QR for Alpha' }));
    await screen.findByRole('img', { name: 'Show MeshCore channel QR for Alpha' });
    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalled();
    });

    const alphaRow = screen.getByText('Alpha').closest('.space-y-1');
    expect(alphaRow).not.toBeNull();
    await user.click(within(alphaRow as HTMLElement).getByRole('button', { name: 'Delete' }));
    await user.click(within(alphaRow as HTMLElement).getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(onMeshcoreDeleteChannel).toHaveBeenCalledWith(0);
    });
    expect(
      screen.queryByRole('img', { name: 'Show MeshCore channel QR for Alpha' }),
    ).not.toBeInTheDocument();
  });
});

describe('RadioPanel Meshtastic channel edit form placement', () => {
  const secondaryChannelConfig = {
    index: 1,
    role: MESHTASTIC_CHANNEL_ROLE.SECONDARY,
    name: 'Secondary',
    psk: new Uint8Array([0x01]),
    uplinkEnabled: false,
    downlinkEnabled: false,
    positionPrecision: 0,
  };

  it('renders the edit form under the selected slot row, not after URL import/export', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          channelConfigs={[primaryChannelConfig, secondaryChannelConfig]}
          meshtasticLoraConfig={{ region: 1, modemPreset: 0, usePreset: true }}
        />
      </ToastProvider>,
    );

    await openChannelsSection(user);

    const secondarySlot = screen
      .getAllByRole('button')
      .find((b) => b.classList.contains('text-left') && b.textContent?.includes('Secondary'));
    expect(secondarySlot).toBeTruthy();
    await user.click(secondarySlot!);

    const editTitle = await screen.findByRole('heading', { name: 'Edit Channel 1' });
    const itemWrapper = editTitle.closest('.space-y-1');
    expect(itemWrapper).not.toBeNull();
    expect(itemWrapper!.textContent).toContain('Secondary');
    expect(within(itemWrapper as HTMLElement).getByLabelText('Name')).toBeInTheDocument();

    const channelList = itemWrapper!.parentElement;
    expect(channelList).not.toBeNull();
    const items = [...channelList!.children].filter((el) => el.classList.contains('space-y-1'));
    expect(items.length).toBeGreaterThanOrEqual(2);
    expect(items[1]).toBe(itemWrapper);

    const hint = screen.getByText(/Select a channel to edit/i);
    expect(hint.compareDocumentPosition(editTitle) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('scrolls the Meshtastic edit form into view when a slot is selected', async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi
      .spyOn(HTMLElement.prototype, 'scrollIntoView')
      .mockImplementation(() => {});

    render(
      <ToastProvider>
        <RadioPanel {...defaultProps} isConnected channelConfigs={[primaryChannelConfig]} />
      </ToastProvider>,
    );

    await openChannelsSection(user);
    scrollIntoView.mockClear();

    const primarySlot = screen
      .getAllByRole('button')
      .find((b) => b.classList.contains('text-left') && b.textContent?.includes('Primary'));
    expect(primarySlot).toBeTruthy();
    await user.click(primarySlot!);

    await screen.findByRole('heading', { name: 'Edit Channel 0' });
    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalled();
    });
  });
});

describe('RadioPanel MeshCore channel edit form placement', () => {
  async function openMeshcoreChannelsDetails(user: ReturnType<typeof userEvent.setup>) {
    const channelsDetails = [...document.querySelectorAll('details')].find((d) => {
      const span = d.querySelector(':scope > summary > span');
      return span?.textContent?.trim() === 'Channels (MeshCore)';
    });
    expect(channelsDetails).toBeDefined();
    await user.click(channelsDetails!.querySelector('summary')!);
  }

  it('renders the edit form under the clicked channel row, not after the list', async () => {
    const user = userEvent.setup();
    const secretA = new Uint8Array(16).fill(0x11);
    const secretB = new Uint8Array(16).fill(0x22);
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          meshcoreChannels={[
            { index: 0, name: 'Alpha', secret: secretA },
            { index: 1, name: 'Beta', secret: secretB },
          ]}
        />
      </ToastProvider>,
    );

    await openMeshcoreChannelsDetails(user);

    const alphaRow = screen.getByText('Alpha').closest('.space-y-1');
    expect(alphaRow).not.toBeNull();
    await user.click(within(alphaRow as HTMLElement).getByRole('button', { name: 'Edit' }));

    const editTitle = await screen.findByRole('heading', { name: 'Edit Channel 0' });
    expect(alphaRow!.contains(editTitle)).toBe(true);
    expect(alphaRow!.textContent).not.toContain('Beta');

    const channelList = alphaRow!.parentElement;
    expect(channelList).not.toBeNull();
    const items = [...channelList!.children].filter((el) => el.classList.contains('space-y-1'));
    expect(items).toHaveLength(2);
    expect(items[0]).toBe(alphaRow);
    expect(items[1]?.textContent).toContain('Beta');
    expect(items[1]?.textContent).not.toContain('Edit Channel');
  });

  it('keeps the add-channel form below QR ingest, not inline on a row', async () => {
    const user = userEvent.setup();
    const secretA = new Uint8Array(16).fill(0x11);
    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          meshcoreChannels={[{ index: 0, name: 'Alpha', secret: secretA }]}
        />
      </ToastProvider>,
    );

    await openMeshcoreChannelsDetails(user);
    await user.click(screen.getByRole('button', { name: '+ Add Channel' }));

    const addTitle = await screen.findByRole('heading', { name: 'Add Channel' });
    const alphaRow = screen.getByText('Alpha').closest('.space-y-1');
    expect(alphaRow).not.toBeNull();
    expect(alphaRow!.contains(addTitle)).toBe(false);

    // QR ingest is labeled and sits above the channel list / add form (not nested in a row).
    const qrHeading = screen.getByText('Add from QR');
    expect(
      qrHeading.compareDocumentPosition(addTitle) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByLabelText(/Index \(0–/i)).toBeInTheDocument();
  });

  it('scrolls the MeshCore edit form into view when Edit is clicked', async () => {
    const user = userEvent.setup();
    const secretA = new Uint8Array(16).fill(0x11);
    const scrollIntoView = vi
      .spyOn(HTMLElement.prototype, 'scrollIntoView')
      .mockImplementation(() => {});

    render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCORE_CAPABILITIES}
          meshcoreChannels={[{ index: 0, name: 'Alpha', secret: secretA }]}
        />
      </ToastProvider>,
    );

    await openMeshcoreChannelsDetails(user);
    scrollIntoView.mockClear();

    const alphaRow = screen.getByText('Alpha').closest('.space-y-1');
    expect(alphaRow).not.toBeNull();
    await user.click(within(alphaRow as HTMLElement).getByRole('button', { name: 'Edit' }));

    await screen.findByRole('heading', { name: 'Edit Channel 0' });
    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalled();
    });
  });

  it('renders RadioPanel ConfigToggle switches with role="switch", accessible labels, high-contrast thumbs, and zero axe violations', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHTASTIC_CAPABILITIES}
          deviceOwner={{ longName: 'Base', shortName: 'BASE', isLicensed: true }}
        />
      </ToastProvider>,
    );

    await user.click(screen.getByText('Device User / Identity'));
    const licensedSwitch = screen.getByRole('switch', { name: /Licensed \(Ham Radio Operator\)/i });
    expect(licensedSwitch).toHaveAttribute('aria-checked', 'true');
    expect(licensedSwitch).toHaveClass('bg-brand-green');
    const thumb = licensedSwitch.querySelector('span[aria-hidden="true"]');
    expect(thumb).toHaveClass('bg-app-bg');
    expect(thumb).not.toHaveClass('bg-white');

    const userSection = container.querySelector('[data-setting-anchor="radio.user.section"]');
    expect(userSection).not.toBeNull();
    hydrateAxeThemeColors(userSection as HTMLElement);
    expect(await axe(userSection as HTMLElement)).toHaveNoViolations();
  });

  it('wraps the MeshCom callsign input inside its data-setting-anchor so focus jump reaches it', () => {
    const { container } = render(
      <ToastProvider>
        <RadioPanel
          {...defaultProps}
          isConnected
          capabilities={MESHCOM_CAPABILITIES}
          deviceOwner={{ longName: 'OE1ABC-1', shortName: 'Alex', isLicensed: true }}
        />
      </ToastProvider>,
    );
    const anchor = container.querySelector('[data-setting-anchor="radio.user.meshcomCallsign"]');
    expect(anchor).not.toBeNull();
    expect(anchor?.querySelector('input#radio-long-name')).not.toBeNull();
  });
});
