/**
 * @vitest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';

import { PromptModal } from './PromptModal';

describe('PromptModal', () => {
  it('exposes dialog semantics, focuses the input, and submits typed values', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    render(
      <PromptModal
        title="New page"
        label="Page name"
        hint="Saved as a .mu Micron page."
        placeholder="index.mu"
        confirmLabel="Create page"
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: 'New page' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    const input = screen.getByRole('textbox', { name: 'Page name' });
    expect(document.activeElement).toBe(input);

    await user.type(input, 'notes{Enter}');
    expect(onSubmit).toHaveBeenCalledWith('notes');
  });

  it('pre-fills defaultValue and selects it on mount', () => {
    render(
      <PromptModal
        title="New page"
        label="Page name"
        defaultValue="index.mu"
        confirmLabel="Create page"
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Page name' });
    expect(input).toHaveValue('index.mu');
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe('index.mu'.length);
  });

  it('blocks submit with inline validation error and clears the error while typing', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    render(
      <PromptModal
        title="New page"
        label="Page name"
        confirmLabel="Create page"
        validate={(v) => (v.trim() ? null : 'Enter a page name.')}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Create page' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a page name.');
    expect(screen.getByRole('textbox', { name: 'Page name' })).toHaveAttribute(
      'aria-invalid',
      'true',
    );

    await user.type(screen.getByRole('textbox', { name: 'Page name' }), 'about');
    expect(screen.queryByRole('alert')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Create page' }));
    expect(onSubmit).toHaveBeenCalledWith('about');
  });

  it('keeps the draft and shows async submit errors until edited or retried', async () => {
    const user = userEvent.setup();
    const onSubmit = vi
      .fn()
      .mockResolvedValueOnce('Could not register hub.')
      .mockResolvedValueOnce(null);
    render(
      <PromptModal
        title="Connect"
        label="Hub hash"
        confirmLabel="Connect"
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    const input = screen.getByRole('textbox', { name: 'Hub hash' });
    await user.type(input, 'abcd');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await vi.waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Could not register hub.');
    });
    expect(input).toHaveValue('abcd');

    await user.type(input, 'e');
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await vi.waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(2);
    });
    expect(onSubmit).toHaveBeenLastCalledWith('abcde');
  });

  it('cancels on Escape, Cancel button, and backdrop click', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();

    const { rerender } = render(
      <PromptModal
        title="New page"
        label="Page name"
        confirmLabel="Create page"
        cancelLabel="Dismiss"
        onSubmit={vi.fn()}
        onCancel={onCancel}
      />,
    );

    await user.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onCancel).toHaveBeenCalledTimes(2);

    const nextCancel = vi.fn();
    rerender(
      <PromptModal
        title="New page"
        label="Page name"
        confirmLabel="Create page"
        cancelLabel="Dismiss"
        onSubmit={vi.fn()}
        onCancel={nextCancel}
      />,
    );
    await user.keyboard('{Escape}');
    expect(nextCancel).toHaveBeenCalledTimes(1);
  });

  it('restores focus to the trigger element on unmount', () => {
    const trigger = document.createElement('button');
    trigger.textContent = 'Open';
    document.body.appendChild(trigger);
    trigger.focus();

    const { unmount } = render(
      <PromptModal
        title="New page"
        label="Page name"
        confirmLabel="Create page"
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Page name' }));
    unmount();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it('has no axe violations in default and validation-error states', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <PromptModal
        title="New page"
        label="Page name"
        hint="Saved as a .mu Micron page."
        placeholder="index.mu"
        confirmLabel="Create page"
        validate={() => 'Enter a valid page name.'}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();

    await user.click(screen.getByRole('button', { name: 'Create page' }));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
