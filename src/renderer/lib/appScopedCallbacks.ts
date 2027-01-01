import { MESHCORE_ROOM_MESSAGE_CHANNEL } from '@/shared/meshcoreContactHwLabels';

import type { PositionHistoryState } from '../stores/positionHistoryStore';
import {
  clearPersistedLastReadForProtocol,
  clearPersistedRoomsLastRead,
  removePersistedLastReadForChannel,
} from './chatPanelProtocolStorage';
import type { MessageClearRefreshOptions } from './hydrateIdentityStoresFromDb';
import type { LauncherContactItem, LauncherSettingItem } from './launcherDestinations';
import { nodeDisplayName, nodeLabelForRawPacket } from './nodeLongNameOrHex';
import type { ProtocolCapabilities } from './radio/BaseRadioProvider';
import { buildSettingSearchItems, type SettingSearchEntry } from './settingsSearch';
import { TAB_SLOT_IDS } from './tabSlotIds';
import type { MeshNode, MeshProtocol, PositionPoint } from './types';

export type TranslateSetting = Parameters<typeof buildSettingSearchItems>[2];

export interface LauncherContactsSource {
  hasReticulumPeersList: boolean;
  reticulumUiNodes: ReadonlyMap<number, MeshNode>;
  nodesForUi: ReadonlyMap<number, MeshNode>;
  protocol: MeshProtocol;
  activeSelfNodeNum: number;
}

export interface RefreshPanelActions {
  refreshNodesFromDb: () => unknown;
  refreshMessagesFromDb: (opts?: { replaceFromDb?: boolean }) => unknown;
}

export type RefreshNodesFromDb = (opts: { nodesMode?: 'upsert' | 'replace' }) => unknown;
export type RefreshMessagesFromDb = (opts: { messagesMode?: 'upsert' | 'replace' }) => unknown;

export interface RefreshNodesFromDbSource {
  protocol: MeshProtocol;
  hasRemoteAdmin: boolean;
  panelActions: RefreshPanelActions;
  refreshMeshcomNodesInStore: RefreshNodesFromDb;
  refreshMeshcoreNodesInStore: RefreshNodesFromDb;
}

export interface RefreshMessagesFromDbSource {
  protocol: MeshProtocol;
  hasRemoteAdmin: boolean;
  hasRoomServersPanel: boolean;
  panelActions: RefreshPanelActions;
  refreshMeshtasticMessagesInStore: RefreshMessagesFromDb;
  refreshMeshcomMessagesInStore: RefreshMessagesFromDb;
  refreshMeshcoreMessagesInStore: RefreshMessagesFromDb;
}

/**
 * Snapshot/render-time callbacks created outside App's render context. Kept behind a module
 * object so bundler inlining cannot recreate closures inside the hook/App context chain.
 */
export const appScopedCallbacks = {
  createRawPacketNodeLabelGetter(
    nodesForUi: ReadonlyMap<number, MeshNode>,
    protocol: MeshProtocol,
  ): (id: number) => string {
    return (id: number) => nodeLabelForRawPacket(nodesForUi.get(id), id, protocol);
  },

  createSelectedNodeHistorySelector(
    selectedNodeId: number | null,
  ): (state: PositionHistoryState) => PositionPoint[] | undefined {
    return (state) => (selectedNodeId == null ? undefined : state.history.get(selectedNodeId));
  },

  createLauncherSettingsBuilder(
    settingSearchEntries: readonly SettingSearchEntry[] | null,
    capabilities: ProtocolCapabilities,
    tabIndexToPanelIndex: readonly number[],
    t: TranslateSetting,
  ): () => LauncherSettingItem[] {
    return () =>
      buildSettingSearchItems(
        settingSearchEntries ?? [],
        {
          capabilities,
          visibleSlots: new Set(tabIndexToPanelIndex.flatMap((i) => TAB_SLOT_IDS[i] ?? [])),
        },
        t,
      );
  },

  createLauncherContactsBuilder(source: LauncherContactsSource): () => LauncherContactItem[] {
    return () => {
      const items: LauncherContactItem[] = [];
      if (source.hasReticulumPeersList) {
        for (const node of source.reticulumUiNodes.values()) {
          const hash = node.reticulum_destination_hash;
          if (!hash) continue;
          const name = nodeDisplayName(node, 'reticulum') || hash.slice(0, 8);
          items.push({
            id: hash,
            name,
            detail: hash.slice(0, 8),
            search: `${name} ${hash}`.toLowerCase(),
          });
        }
        return items;
      }
      for (const node of source.nodesForUi.values()) {
        if (node.node_id === source.activeSelfNodeNum) continue;
        const name = nodeDisplayName(node, source.protocol);
        const hex = (node.node_id >>> 0).toString(16).padStart(8, '0');
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- runtime node records may omit display-name fields.
        const shortName = node.short_name?.trim() ?? '';
        items.push({
          id: String(node.node_id),
          name,
          detail: shortName || hex,
          search: `${name} ${shortName} ${hex}`.toLowerCase(),
        });
      }
      return items;
    };
  },

  createRefreshNodesFromDb(source: RefreshNodesFromDbSource): () => void {
    return () => {
      if (source.protocol === 'meshcom') {
        void source.refreshMeshcomNodesInStore({ nodesMode: 'replace' });
      } else if (source.hasRemoteAdmin) {
        void source.panelActions.refreshNodesFromDb();
      } else {
        void source.panelActions.refreshNodesFromDb();
        void source.refreshMeshcoreNodesInStore({ nodesMode: 'replace' });
      }
    };
  },

  createRefreshMessagesFromDb(
    source: RefreshMessagesFromDbSource,
  ): (opts?: MessageClearRefreshOptions) => void {
    return (opts) => {
      const replace =
        opts?.replaceFromDb === true ||
        opts?.messagesMode === 'replace' ||
        opts?.clearedAll === true ||
        opts?.clearedChannel != null;
      const messagesMode = replace ? 'replace' : 'upsert';
      const replaceFromDb = replace;

      if (source.protocol === 'meshcom') {
        void source.refreshMeshcomMessagesInStore({ messagesMode });
      } else if (source.hasRemoteAdmin) {
        void source.panelActions.refreshMessagesFromDb({ replaceFromDb });
        void source.refreshMeshtasticMessagesInStore({ messagesMode });
      } else {
        void source.panelActions.refreshMessagesFromDb({ replaceFromDb });
        void source.refreshMeshcoreMessagesInStore({ messagesMode });
      }

      if (opts?.clearedAll) {
        clearPersistedLastReadForProtocol(source.protocol);
        if (source.hasRoomServersPanel) {
          clearPersistedRoomsLastRead();
        }
      } else if (opts?.clearedChannel != null) {
        removePersistedLastReadForChannel(source.protocol, opts.clearedChannel);
        if (source.hasRoomServersPanel && opts.clearedChannel === MESHCORE_ROOM_MESSAGE_CHANNEL) {
          clearPersistedRoomsLastRead();
        }
      }
    };
  },
};
