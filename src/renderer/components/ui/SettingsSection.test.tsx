import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';

import { SettingsCollapsible, SettingsSection } from './SettingsSection';

describe('SettingsSection', () => {
  it('renders a muted title outside a filled card', () => {
    const { container } = render(
      <SettingsSection title="Window" description="Tray behavior">
        <span>Close to tray</span>
      </SettingsSection>,
    );
    const heading = screen.getByRole('heading', { name: 'Window' });
    expect(heading.className).toContain('text-muted');
    expect(screen.getByText('Tray behavior')).toBeInTheDocument();
    const card = container.querySelector('.bg-deep-black.rounded-xl');
    expect(card).toBeTruthy();
    expect(card).toHaveTextContent('Close to tray');
  });

  it('has no axe violations', async () => {
    const { container } = render(
      <SettingsSection title="Updates">
        <label>
          <input type="checkbox" /> Auto-download
        </label>
      </SettingsSection>,
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('SettingsCollapsible', () => {
  it('starts collapsed by default', () => {
    const { container } = render(
      <SettingsCollapsible title="Renderer memory" anchorId="app.support.rendererMemory">
        <p>Sample chart</p>
      </SettingsCollapsible>,
    );
    const details = container.querySelector('details');
    expect(details).toBeInstanceOf(HTMLDetailsElement);
    expect(details!.open).toBe(false);
    expect(details).toHaveAttribute('data-setting-anchor', 'app.support.rendererMemory');
    const summary = screen.getByText('Renderer memory');
    expect(summary.closest('summary')?.className).toContain('text-muted');
    expect(summary.closest('summary')?.className).not.toContain('text-ink-200');
  });

  it('opens by default when defaultOpen is true', () => {
    const { container } = render(
      <SettingsCollapsible title="Open section" defaultOpen>
        <p>Visible</p>
      </SettingsCollapsible>,
    );
    const details = container.querySelector('details');
    expect(details).toBeInstanceOf(HTMLDetailsElement);
    expect(details!.open).toBe(true);
  });

  it('uses danger chrome when variant is danger', () => {
    const { container } = render(
      <SettingsCollapsible title="Danger zone" variant="danger">
        <button type="button">Clear</button>
      </SettingsCollapsible>,
    );
    const details = container.querySelector('details');
    expect(details?.className).toContain('border-red-900');
    expect(screen.getByText('Danger zone').closest('summary')?.className).toContain('text-red-300');
  });

  it('uses orange warning chrome when variant is warning', () => {
    const { container } = render(
      <SettingsCollapsible title="Storage cleanup" variant="warning">
        <button type="button">Clean up</button>
      </SettingsCollapsible>,
    );
    const details = container.querySelector('details');
    expect(details?.className).toContain('border-orange-900');
    expect(screen.getByText('Storage cleanup').closest('summary')?.className).toContain(
      'text-orange-300',
    );
  });

  it('uses red emergency chrome when variant is emergency', () => {
    const { container } = render(
      <SettingsCollapsible title="Emergency & SAR" variant="emergency">
        <p>Emergency details</p>
      </SettingsCollapsible>,
    );
    const details = container.querySelector('details');
    expect(details?.className).toContain('border-red-800/70');
    expect(details?.className).toContain('bg-red-950/25');
    const summary = screen.getByText('Emergency & SAR').closest('summary');
    expect(summary?.className).toContain('text-red-100');
    expect(details!.open).toBe(false);
  });

  it('notifies onToggle when opened', () => {
    const onToggle = vi.fn();
    const { container } = render(
      <SettingsCollapsible title="AI" onToggle={onToggle}>
        <p>Body</p>
      </SettingsCollapsible>,
    );
    const details = container.querySelector('details');
    expect(details).toBeInstanceOf(HTMLDetailsElement);
    details!.open = true;
    fireEvent(details!, new Event('toggle', { bubbles: true }));
    expect(onToggle).toHaveBeenCalledWith(true);
  });

  it('renders a docs link in the summary without toggling the section', () => {
    const { container } = render(
      <SettingsCollapsible title="Local API" docsHref="https://example.test/local-api/">
        <p>Body</p>
      </SettingsCollapsible>,
    );
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', 'https://example.test/local-api/');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.closest('details')).toBeNull();
    expect(screen.getByText('Local API').closest('summary')).toHaveClass('pr-24');
    fireEvent.click(link);
    expect(container.querySelector('details')?.open).toBe(false);
  });

  it('forwards a ref to the details element', () => {
    const ref = { current: null as HTMLDetailsElement | null };
    render(
      <SettingsCollapsible ref={ref} title="Ref section">
        <p>Body</p>
      </SettingsCollapsible>,
    );
    expect(ref.current).toBeInstanceOf(HTMLDetailsElement);
    ref.current!.open = true;
    expect(ref.current!.open).toBe(true);
  });

  it('has no axe violations', async () => {
    const { container } = render(
      <SettingsCollapsible title="Protocols" description="Enable at least one">
        <label>
          <input type="checkbox" /> Meshtastic
        </label>
      </SettingsCollapsible>,
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
