import type { ReactNode } from 'react';

export function LocalDiscoveryCard({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <section
      data-setting-anchor="radio.localMeshDiscovery"
      data-testid={testId}
      className="border-ink-700 bg-ink-900/40 rounded-card space-y-3 border p-4"
    >
      {children}
    </section>
  );
}
