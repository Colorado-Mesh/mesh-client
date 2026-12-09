import type { ReactNode } from 'react';

import { SettingsCollapsible } from './ui/SettingsSection';

export interface MqttBrokerEditorProps {
  title: ReactNode;
  /** Editors are open by default; MeshCore keeps the per-broker selection collapse. */
  defaultOpen?: boolean;
  children: ReactNode;
}

/**
 * Shared chrome for a selected MQTT broker's settings so the MeshCore, Meshtastic feed, and
 * primary-broker editors all use the same bordered collapsible section.
 */
export function MqttBrokerEditor({ title, defaultOpen = true, children }: MqttBrokerEditorProps) {
  return (
    <SettingsCollapsible
      title={title}
      titleAs="span"
      defaultOpen={defaultOpen}
      className="border-ink-800 border-t pt-4"
      bodyClassName="space-y-4 pt-3"
    >
      {children}
    </SettingsCollapsible>
  );
}
