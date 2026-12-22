import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { MeshcoreAdvertFloodScopeSection } from './MeshcoreAdvertFloodScopeSection';

function renderSection(
  props: Partial<React.ComponentProps<typeof MeshcoreAdvertFloodScopeSection>> = {},
) {
  const onApplyFloodScope = vi.fn().mockResolvedValue(undefined);
  render(
    <MeshcoreAdvertFloodScopeSection
      disabled={false}
      isConnected
      supported
      currentScopeName={null}
      savedPresets={['#no-oslo', '#no-0301']}
      onApplyFloodScope={onApplyFloodScope}
      {...props}
    />,
  );
  return onApplyFloodScope;
}

describe('MeshcoreAdvertFloodScopeSection', () => {
  it('explains the firmware requirement when unsupported', () => {
    renderSection({ supported: false });
    expect(
      screen.getByText('Flood advert scope requires MeshCore firmware v1.15.0 or newer.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });

  it('applies a saved scope as a plain name', async () => {
    const onApply = renderSection({ currentScopeName: 'no-oslo' });
    expect(screen.getByRole('radio', { name: 'Saved scope' })).toBeChecked();
    expect(screen.getByRole('combobox', { name: 'Saved advert scope' })).toHaveValue('no-oslo');
    fireEvent.change(screen.getByRole('combobox', { name: 'Saved advert scope' }), {
      target: { value: 'no-0301' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply advert scope' }));
    await waitFor(() => {
      expect(onApply).toHaveBeenCalledWith('no-0301');
    });
    expect(await screen.findByText('Flood advert scope applied')).toBeInTheDocument();
  });

  it('applies and clears a custom plain name', async () => {
    const onApply = renderSection({ currentScopeName: null });
    expect(screen.getByRole('radio', { name: 'None (unscoped)' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Custom region name' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Custom region name' }), {
      target: { value: '#no-1133' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply advert scope' }));
    await waitFor(() => {
      expect(onApply).toHaveBeenLastCalledWith('no-1133');
    });

    fireEvent.click(screen.getByRole('radio', { name: 'None (unscoped)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply advert scope' }));
    await waitFor(() => {
      expect(onApply).toHaveBeenLastCalledWith('');
    });
  });

  it('rejects an invalid custom name without applying', async () => {
    const onApply = renderSection();
    fireEvent.click(screen.getByRole('radio', { name: 'Custom region name' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Custom region name' }), {
      target: { value: '$private' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply advert scope' }));
    expect(
      await screen.findByText(
        'Enter a valid region name (for example no-oslo or us-co; max 30 bytes, no spaces).',
      ),
    ).toBeInTheDocument();
    expect(onApply).not.toHaveBeenCalled();
  });

  it('shows a failed apply and logs it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onApply = renderSection({
      currentScopeName: 'no-oslo',
      onApplyFloodScope: vi.fn().mockRejectedValue(new Error('radio offline')),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply advert scope' }));
    expect(await screen.findByText('Flood advert scope failed: radio offline')).toBeInTheDocument();
    expect(warn).toHaveBeenCalledWith(
      'mcL1662 [MeshcoreAdvertFloodScopeSection] apply failed radio offline',
    );
    warn.mockRestore();
    expect(onApply).not.toHaveBeenCalled();
  });

  it('shows an unknown current scope and blocks applying the default selection', () => {
    const onApply = renderSection({ currentScopeKnown: false, currentScopeName: null });
    expect(screen.getByText('Radio advert scope: Unknown (not verified)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply advert scope' })).toBeDisabled();
    expect(onApply).not.toHaveBeenCalled();
  });

  it('omits the standalone Apply button in embedded mode', () => {
    renderSection({ embedded: true, currentScopeName: 'no-oslo' });
    expect(screen.queryByRole('button', { name: 'Apply advert scope' })).not.toBeInTheDocument();
  });
});
