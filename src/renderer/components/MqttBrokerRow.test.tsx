import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { MqttBrokerRow, type MqttBrokerRowLabels } from './MqttBrokerRow';

const labels: MqttBrokerRowLabels = {
  connectAria: 'Connect Liam',
  cancelAria: 'Cancel connecting Liam',
  disconnectAria: 'Disconnect Liam',
  reconnectAria: 'Reconnect Liam with updated settings',
  editAria: 'Edit Liam',
  enabledAria: 'Connect Liam on launch',
  deleteAria: 'Delete Liam',
  connect: 'Connect',
  cancel: 'Cancel',
  disconnect: 'Disconnect',
  reconnect: 'Reconnect',
  edit: 'Edit',
  autoConnect: 'Auto-connect',
  deleteLabel: 'Delete',
};

function renderRow(overrides: Partial<Parameters<typeof MqttBrokerRow>[0]> = {}) {
  const handlers = {
    onConnect: vi.fn(),
    onCancel: vi.fn(),
    onDisconnect: vi.fn(),
    onReconnect: vi.fn(),
    onEdit: vi.fn(),
    onToggleEnabled: vi.fn(),
    onDelete: vi.fn(),
  };
  render(
    <ul>
      <MqttBrokerRow
        name="Liam"
        roleLabel="Uplink only"
        status="disconnected"
        statusLabel="Off"
        endpoint="mqtt.example.net:1883"
        topic="msh/US/2/e/…"
        enabled={false}
        labels={labels}
        {...handlers}
        {...overrides}
      />
    </ul>,
  );
  return handlers;
}

describe('MqttBrokerRow', () => {
  it('renders endpoint, topic, role, status, and the connect action', () => {
    renderRow();
    expect(screen.getByText('mqtt.example.net:1883 · msh/US/2/e/…')).toBeInTheDocument();
    expect(screen.getByText('Uplink only')).toBeInTheDocument();
    expect(screen.getByText('Off')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect Liam' })).toBeInTheDocument();
  });

  it('keeps room for the name, so the actions wrap below it on a phone', () => {
    renderRow();
    const row = screen.getByRole('listitem').firstElementChild;
    expect(row).toHaveClass('flex-wrap');
    expect(row?.firstElementChild).toHaveClass('min-w-[10rem]', 'flex-1');
    expect(row?.firstElementChild).toContainElement(screen.getByText('Liam'));
  });

  it('calls connect, edit, auto-connect, and delete handlers', async () => {
    const user = userEvent.setup();
    const handlers = renderRow();
    await user.click(screen.getByRole('button', { name: 'Connect Liam' }));
    await user.click(screen.getByRole('button', { name: 'Edit Liam' }));
    await user.click(screen.getByRole('checkbox', { name: 'Connect Liam on launch' }));
    await user.click(screen.getByRole('button', { name: 'Delete Liam' }));
    expect(handlers.onConnect).toHaveBeenCalledTimes(1);
    expect(handlers.onEdit).toHaveBeenCalledTimes(1);
    expect(handlers.onToggleEnabled).toHaveBeenCalledWith(true);
    expect(handlers.onDelete).toHaveBeenCalledTimes(1);
  });

  it('shows cancel while connecting', async () => {
    const user = userEvent.setup();
    const handlers = renderRow({ status: 'connecting', statusLabel: 'Connecting' });
    await user.click(screen.getByRole('button', { name: 'Cancel connecting Liam' }));
    expect(handlers.onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Connect Liam' })).not.toBeInTheDocument();
  });

  it('shows reconnect and disconnect on a connected dirty session', async () => {
    const user = userEvent.setup();
    const handlers = renderRow({ status: 'connected', statusLabel: 'Connected', dirty: true });
    await user.click(screen.getByRole('button', { name: 'Reconnect Liam with updated settings' }));
    await user.click(screen.getByRole('button', { name: 'Disconnect Liam' }));
    expect(handlers.onReconnect).toHaveBeenCalledTimes(1);
    expect(handlers.onDisconnect).toHaveBeenCalledTimes(1);
  });

  it('omits delete when no handler is supplied and renders optional activity', () => {
    renderRow({ onDelete: undefined, activity: <span>RX 2 · TX 1</span> });
    expect(screen.queryByRole('button', { name: 'Delete Liam' })).not.toBeInTheDocument();
    expect(screen.getByText('RX 2 · TX 1')).toBeInTheDocument();
  });

  it('marks the edit button expanded when the inline editor is open', () => {
    renderRow({ editExpanded: true });
    expect(screen.getByRole('button', { name: 'Edit Liam' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });
});
