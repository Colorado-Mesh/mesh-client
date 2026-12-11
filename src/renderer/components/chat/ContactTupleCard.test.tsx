import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';

import { ContactTupleCard } from './ContactTupleCard';

const TUPLE = {
  publicKeyHex: 'a'.repeat(64),
  type: 1 as const,
  name: 'Roseville',
};

describe('ContactTupleCard', () => {
  it('adds a contact and reports success', async () => {
    const onAdd = vi.fn().mockResolvedValue(true);
    render(<ContactTupleCard tuple={TUPLE} onAdd={onAdd} />);
    await userEvent.click(screen.getByRole('button', { name: /add contact Roseville/i }));
    expect(onAdd).toHaveBeenCalledWith(TUPLE);
    expect(await screen.findByRole('button', { name: /add contact Roseville/i })).toHaveTextContent(
      'Added',
    );
  });

  it('shows a failure state without crashing', async () => {
    render(<ContactTupleCard tuple={TUPLE} onAdd={() => false} />);
    await userEvent.click(screen.getByRole('button', { name: /add contact Roseville/i }));
    expect(await screen.findByText('Failed')).toBeInTheDocument();
  });

  it('allows another Add attempt after a failure', async () => {
    const onAdd = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<ContactTupleCard tuple={TUPLE} onAdd={onAdd} />);
    await userEvent.click(screen.getByRole('button', { name: /add contact Roseville/i }));
    expect(await screen.findByText('Failed')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /add contact Roseville/i }));
    expect(await screen.findByText('Added')).toBeInTheDocument();
    expect(onAdd).toHaveBeenCalledTimes(2);
  });

  it('has no axe violations', async () => {
    const { container } = render(<ContactTupleCard tuple={TUPLE} onAdd={() => true} />);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
