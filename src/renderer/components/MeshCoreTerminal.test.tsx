// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { MeshCoreTerminal } from './MeshCoreTerminal';

describe('MeshCoreTerminal', () => {
  it('runs a quick command in its own view and shows the reply', async () => {
    const run = vi.fn().mockResolvedValue({ reply: 'meshcore 1.19' });
    render(
      <MeshCoreTerminal
        cli={{ available: true, run, rebootAndReconnect: vi.fn(), powerOff: vi.fn() }}
        disabled={false}
        selfName="M9"
        firmwareVersion="1.19"
      />,
    );
    const input = screen.getByLabelText('Companion command');
    input.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Run read-only command ver' }));
    expect(await screen.findByText('meshcore 1.19')).toBeInTheDocument();
    expect(run).toHaveBeenCalledWith('ver');
    expect(screen.getByText('> ver')).toBeInTheDocument();
    await vi.waitFor(() => {
      expect(input).toHaveFocus();
    });
  });

  it('uses lifecycle reboot/poweroff actions after confirmation', async () => {
    const run = vi.fn().mockResolvedValue({ reply: 'ok' });
    const rebootAndReconnect = vi.fn().mockResolvedValue(undefined);
    const powerOff = vi.fn().mockResolvedValue(undefined);
    render(
      <MeshCoreTerminal
        cli={{ available: true, run, rebootAndReconnect, powerOff }}
        disabled={false}
      />,
    );
    const input = screen.getByLabelText('Companion command');
    fireEvent.change(input, { target: { value: 'reboot' } });
    fireEvent.submit(input.closest('form')!);
    fireEvent.click(await screen.findByRole('button', { name: 'Reboot' }));
    await vi.waitFor(() => {
      expect(rebootAndReconnect).toHaveBeenCalledTimes(1);
    });
    expect(run).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'poweroff' } });
    fireEvent.submit(input.closest('form')!);
    fireEvent.click(await screen.findByRole('button', { name: 'Power off' }));
    await vi.waitFor(() => {
      expect(powerOff).toHaveBeenCalledTimes(1);
    });
    expect(run).not.toHaveBeenCalled();
  });

  it('does not steal focus while inactive and preserves entries when reactivated', async () => {
    const run = vi.fn().mockResolvedValue({ reply: 'meshcore 1.19' });
    const cli = { available: true, run, rebootAndReconnect: vi.fn(), powerOff: vi.fn() };
    const { rerender } = render(<MeshCoreTerminal cli={cli} disabled={false} active={false} />);
    expect(screen.getByLabelText('Companion command')).not.toHaveFocus();
    rerender(<MeshCoreTerminal cli={cli} disabled={false} active />);
    expect(screen.getByLabelText('Companion command')).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Run read-only command ver' }));
    expect(await screen.findByText('meshcore 1.19')).toBeInTheDocument();
    rerender(<MeshCoreTerminal cli={cli} disabled={false} active={false} />);
    expect(screen.getByText('meshcore 1.19')).toBeInTheDocument();
    expect(screen.getByLabelText('Companion command')).not.toHaveFocus();
  });

  it('handles local .help without sending it to the radio', () => {
    const run = vi.fn();
    render(
      <MeshCoreTerminal
        cli={{ available: true, run, rebootAndReconnect: vi.fn(), powerOff: vi.fn() }}
        disabled={false}
      />,
    );
    fireEvent.change(screen.getByLabelText('Companion command'), {
      target: { value: '.help' },
    });
    fireEvent.submit(screen.getByLabelText('Companion command').closest('form')!);
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByText(/Local commands/)).toBeInTheDocument();
  });

  it('handles plain help locally too and keeps focus on the input', async () => {
    const run = vi.fn();
    render(
      <MeshCoreTerminal
        cli={{ available: true, run, rebootAndReconnect: vi.fn(), powerOff: vi.fn() }}
        disabled={false}
      />,
    );
    const input = screen.getByLabelText('Companion command');
    fireEvent.change(input, { target: { value: 'help' } });
    fireEvent.submit(input.closest('form')!);
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByText(/Local commands/)).toBeInTheDocument();
    await vi.waitFor(() => {
      expect(input).toHaveFocus();
    });
  });
});
