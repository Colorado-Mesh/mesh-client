import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { MeshcoreFloodAdvertHeaderButton } from './MeshcoreFloodAdvertHeaderButton';
import { ToastProvider } from './Toast';

function renderButton(onSend = vi.fn().mockResolvedValue(undefined), disabled = false) {
  render(
    <ToastProvider>
      <MeshcoreFloodAdvertHeaderButton disabled={disabled} onSend={onSend} />
    </ToastProvider>,
  );
  return onSend;
}

function renderSplit(onSendZeroHop = vi.fn().mockResolvedValue(undefined), disabled = false) {
  const onSend = vi.fn().mockResolvedValue(undefined);
  render(
    <ToastProvider>
      <MeshcoreFloodAdvertHeaderButton
        disabled={disabled}
        onSend={onSend}
        onSendZeroHop={onSendZeroHop}
      />
    </ToastProvider>,
  );
  return { onSend, onSendZeroHop };
}

describe('MeshcoreFloodAdvertHeaderButton zero-hop (#1100)', () => {
  it('keeps Flood Advert one click and offers Zero-hop Advert from the chevron', async () => {
    const user = userEvent.setup();
    const { onSend, onSendZeroHop } = renderSplit();

    await user.click(screen.getByRole('button', { name: 'Send flood advert' }));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSendZeroHop).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'More advert options' }));
    await user.click(screen.getByRole('menuitem', { name: 'Zero-hop Advert' }));
    expect(onSendZeroHop).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Zero-hop advert sent')).toBeInTheDocument();
  });

  it('reports a failed zero-hop advert', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const user = userEvent.setup();
    renderSplit(vi.fn().mockRejectedValue(new Error('radio offline')));
    await user.click(screen.getByRole('button', { name: 'More advert options' }));
    await user.click(screen.getByRole('menuitem', { name: 'Zero-hop Advert' }));
    expect(await screen.findByText('Advert failed: radio offline')).toBeInTheDocument();
    expect(warn).toHaveBeenCalledWith(
      'mcL0456 [MeshcoreFloodAdvertHeaderButton] zero-hop send failed radio offline',
    );
    warn.mockRestore();
  });

  it('disables both parts, and says why, until the radio is connected', () => {
    renderSplit(undefined, true);
    const options = screen.getByRole('button', { name: 'More advert options' });
    expect(options).toBeDisabled();
    expect(options).toHaveAttribute('title', 'Available once a MeshCore radio is connected');
    expect(screen.getByRole('button', { name: 'Send flood advert' })).toBeDisabled();
  });

  it('shows no chevron without a zero-hop sender', () => {
    renderButton();
    expect(screen.queryByRole('button', { name: 'More advert options' })).toBeNull();
  });
});

describe('MeshcoreFloodAdvertHeaderButton', () => {
  it('sends a flood advert once and reports success', async () => {
    const user = userEvent.setup();
    const onSend = renderButton();

    await user.click(screen.getByRole('button', { name: 'Send flood advert' }));

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Flood advert sent')).toBeInTheDocument();
  });

  it('stays disabled when the companion radio is unavailable', async () => {
    const user = userEvent.setup();
    const onSend = renderButton(undefined, true);
    const button = screen.getByRole('button', { name: 'Send flood advert' });

    expect(button).toBeDisabled();
    await user.click(button);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('says why it is unavailable instead of naming the action', () => {
    renderButton(undefined, true);
    const button = screen.getByRole('button', { name: 'Send flood advert' });
    expect(button).toHaveAttribute('title', 'Available once a MeshCore radio is connected');
  });

  it('names the action in its tooltip when it can be used', () => {
    renderButton();
    const button = screen.getByRole('button', { name: 'Send flood advert' });
    expect(button).toHaveAttribute('title', 'Send flood advert');
  });

  it('prevents another send while one is in progress', async () => {
    let resolveSend: (() => void) | undefined;
    const onSend = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const user = userEvent.setup();
    renderButton(onSend);
    const button = screen.getByRole('button', { name: 'Send flood advert' });

    await user.click(button);
    expect(button).toBeDisabled();
    await user.click(button);
    expect(onSend).toHaveBeenCalledTimes(1);

    resolveSend?.();
    await waitFor(() => {
      expect(button).not.toBeDisabled();
    });
  });

  it('reports a rejected send and allows retrying', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onSend = vi.fn().mockRejectedValue(new Error('radio offline'));
    const user = userEvent.setup();
    renderButton(onSend);
    const button = screen.getByRole('button', { name: 'Send flood advert' });

    await user.click(button);

    expect(await screen.findByText('Advert failed: radio offline')).toBeInTheDocument();
    expect(button).not.toBeDisabled();
    expect(warn).toHaveBeenCalledWith(
      'mcL0456 [MeshcoreFloodAdvertHeaderButton] send failed radio offline',
    );
    warn.mockRestore();
  });
});

describe('MeshcoreFloodAdvertHeaderButton flood advert scope', () => {
  function renderScoped(
    overrides: Partial<React.ComponentProps<typeof MeshcoreFloodAdvertHeaderButton>> = {},
  ) {
    const onSend = vi.fn().mockResolvedValue(undefined);
    const onSendZeroHop = vi.fn().mockResolvedValue(undefined);
    const onChangeFloodScope = vi.fn().mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <MeshcoreFloodAdvertHeaderButton
          disabled={false}
          onSend={onSend}
          onSendZeroHop={onSendZeroHop}
          floodScopeSupported
          floodScopeName="no-oslo"
          floodScopePresets={['#no-oslo', '#no-0301']}
          onChangeFloodScope={onChangeFloodScope}
          {...overrides}
        />
      </ToastProvider>,
    );
    return { onSend, onSendZeroHop, onChangeFloodScope };
  }

  it('shows the current scope in the flood button tooltip', () => {
    renderScoped();
    expect(screen.getByRole('button', { name: 'Send flood advert' })).toHaveAttribute(
      'title',
      'Send flood advert (scope: no-oslo)',
    );
  });

  it('changes the radio advert scope from the chevron menu without sending an advert', async () => {
    const user = userEvent.setup();
    const { onSend, onChangeFloodScope } = renderScoped();

    await user.click(screen.getByRole('button', { name: 'More advert options' }));
    expect(
      screen.getByRole('menuitemradio', { name: 'no-oslo' }).getAttribute('aria-checked'),
    ).toBe('true');
    expect(
      screen.getByRole('menuitemradio', { name: 'no-0301' }).getAttribute('aria-checked'),
    ).toBe('false');

    await user.click(screen.getByRole('menuitemradio', { name: 'no-0301' }));
    expect(onChangeFloodScope).toHaveBeenCalledWith('no-0301');
    expect(onSend).not.toHaveBeenCalled();
    expect(await screen.findByText('Flood advert scope set to no-0301')).toBeInTheDocument();
  });

  it('clears the advert scope to unscoped', async () => {
    const user = userEvent.setup();
    const { onChangeFloodScope } = renderScoped();
    await user.click(screen.getByRole('button', { name: 'More advert options' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Unscoped (no region filter)' }));
    expect(onChangeFloodScope).toHaveBeenCalledWith('');
    expect(await screen.findByText('Flood advert scope cleared (unscoped)')).toBeInTheDocument();
  });

  it('supports adding a custom plain scope from the menu', async () => {
    const user = userEvent.setup();
    const { onChangeFloodScope } = renderScoped();
    await user.click(screen.getByRole('button', { name: 'More advert options' }));
    await user.click(screen.getByRole('menuitem', { name: 'Custom scope…' }));

    const input = await screen.findByRole('textbox', { name: 'Region name' });
    await user.clear(input);
    await user.type(input, 'bad name');
    await user.click(screen.getByRole('button', { name: 'Apply scope' }));
    expect(
      await screen.findByText(
        'Enter a valid region name (for example no-oslo or us-co; max 30 bytes, no spaces).',
      ),
    ).toBeInTheDocument();
    expect(onChangeFloodScope).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, '#no-1133');
    await user.click(screen.getByRole('button', { name: 'Apply scope' }));
    await waitFor(() => {
      expect(onChangeFloodScope).toHaveBeenCalledWith('no-1133');
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('reports a failed scope change and keeps the menu usable', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const user = userEvent.setup();
    const onChangeFloodScope = vi.fn().mockRejectedValue(new Error('radio rejected write'));
    renderScoped({ onChangeFloodScope });
    await user.click(screen.getByRole('button', { name: 'More advert options' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'no-0301' }));
    expect(
      await screen.findByText('Could not change flood advert scope: radio rejected write'),
    ).toBeInTheDocument();
    expect(warn).toHaveBeenCalledWith(
      'mcL1663 [MeshcoreFloodAdvertHeaderButton] change scope failed radio rejected write',
    );
    warn.mockRestore();
  });

  it('does not mark Unscoped checked while the radio scope is unknown', async () => {
    const user = userEvent.setup();
    renderScoped({ floodScopeKnown: false, floodScopeName: null });
    expect(screen.getByRole('button', { name: 'Send flood advert' })).toHaveAttribute(
      'title',
      'Send flood advert (scope unknown)',
    );
    await user.click(screen.getByRole('button', { name: 'More advert options' }));
    expect(
      screen
        .getByRole('menuitemradio', { name: 'Unscoped (no region filter)' })
        .getAttribute('aria-checked'),
    ).toBe('false');
  });

  it('gates the scope menu until the radio reports firmware support', async () => {
    const user = userEvent.setup();
    renderScoped({ floodScopeSupported: false });
    await user.click(screen.getByRole('button', { name: 'More advert options' }));
    expect(screen.queryByRole('menuitemradio')).not.toBeInTheDocument();
  });
});
