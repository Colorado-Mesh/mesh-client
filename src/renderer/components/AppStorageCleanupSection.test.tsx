import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import i18n from '@/renderer/lib/i18n';
import type { AppDataCleanupSummary } from '@/shared/appDataCleanup';

import { AppStorageCleanupSection } from './AppStorageCleanupSection';
import { ToastProvider } from './Toast';

const summary: AppDataCleanupSummary = {
  categories: [
    { id: 'heapSnapshots', bytes: 3_300_000_000, itemCount: 5 },
    { id: 'oldAppLogs', bytes: 8_000, itemCount: 1 },
    { id: 'mecpAuditLog', bytes: 12_000, itemCount: 2 },
    { id: 'rrcHubAuditLog', bytes: 4_000, itemCount: 1 },
  ],
};

async function openSection(container: HTMLElement): Promise<void> {
  const details = container.querySelector('details');
  expect(details).toBeInstanceOf(HTMLDetailsElement);
  await act(async () => {
    const toggled = new Promise<void>((resolve) => {
      details!.addEventListener(
        'toggle',
        () => {
          resolve();
        },
        { once: true },
      );
    });
    details!.open = true;
    await toggled;
  });
}

describe('AppStorageCleanupSection', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    vi.mocked(window.electronAPI.appData.cleanupSummary).mockReset();
    vi.mocked(window.electronAPI.appData.cleanup).mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('scans when opened, defaults MECP off, and cleans only selected categories', async () => {
    vi.mocked(window.electronAPI.appData.cleanupSummary)
      .mockResolvedValueOnce(summary)
      .mockResolvedValueOnce({ categories: [] });
    vi.mocked(window.electronAPI.appData.cleanup).mockResolvedValueOnce({
      categories: [
        { id: 'heapSnapshots', bytesFreed: 3_300_000_000, itemsRemoved: 5, failedCount: 0 },
        { id: 'oldAppLogs', bytesFreed: 8_000, itemsRemoved: 1, failedCount: 0 },
      ],
      totalBytesFreed: 3_300_008_000,
    });
    const { container } = render(
      <ToastProvider>
        <AppStorageCleanupSection />
      </ToastProvider>,
    );
    expect(screen.getByText('Storage cleanup')).toBeInTheDocument();
    expect(
      container.querySelector('details[data-setting-anchor="app.storageCleanup.clean"]'),
    ).not.toBeNull();
    await openSection(container);
    expect(await screen.findByText('Heap snapshots')).toBeVisible();
    const heap = screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'Include Heap snapshots in storage cleanup',
    });
    const mecp = screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'Include MECP received audit log (optional) in storage cleanup',
    });
    expect(heap.checked).toBe(true);
    expect(mecp.checked).toBe(false);
    const rrcAudit = screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'Include RRC hub moderation audit log (optional) in storage cleanup',
    });
    expect(rrcAudit.checked).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Clean up selected' }));
    expect(screen.getByText('Clean up selected files?')).toBeVisible();
    expect(screen.getByText(/Heap snapshots, Old app logs/)).toBeVisible();
    expect(screen.queryByText(/MECP received audit log \(current and rotated backup\)/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
    expect(window.electronAPI.appData.cleanup).toHaveBeenCalledWith([
      'heapSnapshots',
      'oldAppLogs',
    ]);
    expect(await screen.findByText(/Freed 3,300 MB/)).toBeVisible();
    expect(window.electronAPI.appData.cleanupSummary).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('No old or unused files were found.')).toBeVisible();
  });

  it('includes the MECP audit log only when its optional checkbox is checked', async () => {
    vi.mocked(window.electronAPI.appData.cleanupSummary).mockResolvedValue(summary);
    vi.mocked(window.electronAPI.appData.cleanup).mockResolvedValue({
      categories: [
        { id: 'heapSnapshots', bytesFreed: 3_300_000_000, itemsRemoved: 5, failedCount: 0 },
        { id: 'oldAppLogs', bytesFreed: 8_000, itemsRemoved: 1, failedCount: 0 },
        { id: 'mecpAuditLog', bytesFreed: 12_000, itemsRemoved: 2, failedCount: 0 },
      ],
      totalBytesFreed: 3_300_020_000,
    });
    const { container } = render(
      <ToastProvider>
        <AppStorageCleanupSection />
      </ToastProvider>,
    );
    await openSection(container);
    const mecp = await screen.findByRole<HTMLInputElement>('checkbox', {
      name: 'Include MECP received audit log (optional) in storage cleanup',
    });
    fireEvent.click(mecp);
    expect(mecp.checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Clean up selected' }));
    expect(
      screen.getByText(
        /MECP received audit log \(current and rotated backup\) will also be permanently deleted/,
      ),
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
    expect(window.electronAPI.appData.cleanup).toHaveBeenCalledWith([
      'heapSnapshots',
      'oldAppLogs',
      'mecpAuditLog',
    ]);
    await waitFor(() => {
      expect(window.electronAPI.appData.cleanupSummary).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText(/Freed 3,300 MB/)).toBeVisible();
  });

  it('reports partial cleanup failures and handles scan failures', async () => {
    vi.mocked(window.electronAPI.appData.cleanupSummary)
      .mockRejectedValueOnce(new Error('scan failed'))
      .mockResolvedValueOnce(summary);
    const { container } = render(
      <ToastProvider>
        <AppStorageCleanupSection />
      </ToastProvider>,
    );
    await openSection(container);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not scan app data. Check the log for details.',
    );
  });

  it('ignores stale scan results when the section is reopened', async () => {
    let resolveFirst!: (value: AppDataCleanupSummary) => void;
    let resolveSecond!: (value: AppDataCleanupSummary) => void;
    const first = new Promise<AppDataCleanupSummary>((resolve) => {
      resolveFirst = resolve;
    });
    const second = new Promise<AppDataCleanupSummary>((resolve) => {
      resolveSecond = resolve;
    });
    vi.mocked(window.electronAPI.appData.cleanupSummary)
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second);
    const { container } = render(<AppStorageCleanupSection />);
    const details = container.querySelector<HTMLDetailsElement>('details')!;
    await openSection(container);
    details.open = false;
    details.dispatchEvent(new Event('toggle', { bubbles: true }));
    await openSection(container);
    const newest: AppDataCleanupSummary = {
      categories: [{ id: 'oldAppLogs', bytes: 42, itemCount: 1 }],
    };
    resolveSecond(newest);
    expect(await screen.findByText('Old app logs')).toBeVisible();
    resolveFirst({ categories: [{ id: 'heapSnapshots', bytes: 99, itemCount: 1 }] });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('Old app logs')).toBeVisible();
    expect(screen.queryByText('Heap snapshots')).toBeNull();
  });

  it('has no axe violations when open with categories', async () => {
    vi.mocked(window.electronAPI.appData.cleanupSummary).mockResolvedValue(summary);
    const { container } = render(<AppStorageCleanupSection />);
    await openSection(container);
    await screen.findByText('Heap snapshots');
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
