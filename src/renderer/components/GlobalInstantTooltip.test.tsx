import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { GlobalInstantTooltip } from './GlobalInstantTooltip';
import { HelpTooltip } from './HelpTooltip';

describe('GlobalInstantTooltip', () => {
  it('shows an instant tooltip for elements with a native title on hover', async () => {
    const user = userEvent.setup();
    render(
      <>
        <GlobalInstantTooltip />
        <button type="button" title="Refresh data">
          Refresh
        </button>
      </>,
    );
    const button = screen.getByRole('button', { name: 'Refresh' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    await user.hover(button);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Refresh data');
    expect(button.getAttribute('title')).toBeNull();
    await user.unhover(button);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(button.getAttribute('title')).toBe('Refresh data');
  });

  it('shows tooltip on keyboard focus', () => {
    render(
      <>
        <GlobalInstantTooltip />
        <button type="button" title="Keyboard tip">
          Action
        </button>
      </>,
    );
    const button = screen.getByRole('button', { name: 'Action' });
    act(() => {
      fireEvent.focus(button);
    });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Keyboard tip');
    act(() => {
      fireEvent.blur(button);
    });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('hides the tooltip when the host is clicked', async () => {
    const user = userEvent.setup();
    render(
      <>
        <GlobalInstantTooltip />
        <button type="button" title="Open menu">
          Menu
        </button>
      </>,
    );
    const button = screen.getByRole('button', { name: 'Menu' });
    await user.hover(button);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Open menu');
    await user.click(button);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(button.getAttribute('title')).toBe('Open menu');
  });

  it('does not intercept HelpTooltip-managed triggers', async () => {
    const user = userEvent.setup();
    render(
      <>
        <GlobalInstantTooltip />
        <HelpTooltip text="Managed help" />
      </>,
    );
    const trigger = document.querySelector('.cursor-help')!;
    await user.hover(trigger);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Managed help');
    expect(screen.getAllByRole('tooltip')).toHaveLength(1);
  });

  it('updates live and preserves the newer title when title changes while hovered', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <>
        <GlobalInstantTooltip />
        <span title="Heard by 1: Hilltop (4 dB)">Heard by 1</span>
      </>,
    );
    const trigger = screen.getByText('Heard by 1');
    await user.hover(trigger);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Heard by 1: Hilltop (4 dB)');

    rerender(
      <>
        <GlobalInstantTooltip />
        <span title="Heard by 2: Hilltop (4 dB); Summit (6 dB)">Heard by 2</span>
      </>,
    );

    // MutationObserver runs on a microtask; flush and verify the live open bubble updated.
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      'Heard by 2: Hilltop (4 dB); Summit (6 dB)',
    );
    expect(trigger.getAttribute('title')).toBeNull();

    // Moving away restores the UPDATED title (never clobbering back to "Heard by 1").
    await user.unhover(trigger);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(trigger.getAttribute('title')).toBe('Heard by 2: Hilltop (4 dB); Summit (6 dB)');

    // Hovering again displays the updated list.
    await user.hover(trigger);
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      'Heard by 2: Hilltop (4 dB); Summit (6 dB)',
    );
  });

  it('does not clobber a synchronous title update when unhover happens before observer flush', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <>
        <GlobalInstantTooltip />
        <span title="Heard by 1: Hilltop">Heard by 1</span>
      </>,
    );
    const trigger = screen.getByText('Heard by 1');
    await user.hover(trigger);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Heard by 1: Hilltop');

    // Update title and fire mouseout synchronously in the same tick (before microtask flush).
    rerender(
      <>
        <GlobalInstantTooltip />
        <span title="Heard by 2: Hilltop; Ridge">Heard by 2</span>
      </>,
    );
    fireEvent.mouseOut(trigger);

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(trigger.getAttribute('title')).toBe('Heard by 2: Hilltop; Ridge');

    fireEvent.mouseOver(trigger);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Heard by 2: Hilltop; Ridge');
  });

  it('hides the tooltip instead of restoring stale text when title is cleared while hovered', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <>
        <GlobalInstantTooltip />
        <span title="Temporary status">Badge</span>
      </>,
    );
    const trigger = screen.getByText('Badge');
    await user.hover(trigger);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Temporary status');

    rerender(
      <>
        <GlobalInstantTooltip />
        <span title="">Badge</span>
      </>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(trigger.getAttribute('title')).toBe('');
  });
});
