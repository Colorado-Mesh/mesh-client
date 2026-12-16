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
    fireEvent.click(screen.getByRole('button', { name: 'Run read-only command ver' }));
    expect(await screen.findByText('meshcore 1.19')).toBeInTheDocument();
    expect(run).toHaveBeenCalledWith('ver');
    expect(screen.getByText('> ver')).toBeInTheDocument();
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
});
