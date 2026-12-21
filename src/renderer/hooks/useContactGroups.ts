/* eslint-disable react-hooks/set-state-in-effect, react-hooks/refs */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { BuiltinContactGroupFilterId } from '@/renderer/lib/contactGroupFilterIds';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';

import type { ContactGroup } from '../../shared/electron-api.types';

export type { BuiltinContactGroupFilterId };

export interface UseContactGroupsResult {
  groups: ContactGroup[];
  selectedGroupId: number | null;
  /** Members of the active list filter group. */
  groupMemberIds: Set<number>;
  /** Members of the group currently inspected in the group manager modal. */
  managerMemberIds: Set<number>;
  setSelectedGroupId: (id: number | null) => void;
  createGroup: (name: string) => Promise<number>;
  updateGroup: (groupId: number, name: string) => Promise<void>;
  deleteGroup: (groupId: number) => Promise<void>;
  addMember: (groupId: number, contactNodeId: number) => Promise<void>;
  removeMember: (groupId: number, contactNodeId: number) => Promise<void>;
  /** Resolves false when a newer member load superseded this request. */
  loadMembers: (groupId: number) => Promise<boolean>;
  reloadGroups: () => Promise<void>;
}

export function useContactGroups(
  selfNodeId: number | null,
  defaultSelectedGroupId: BuiltinContactGroupFilterId | null = null,
): UseContactGroupsResult {
  const [groups, setGroups] = useState<ContactGroup[]>([]);
  const [selectedGroupId, setSelectedGroupIdState] = useState<number | null>(
    defaultSelectedGroupId,
  );
  const [groupMemberIds, setGroupMemberIds] = useState<Set<number>>(new Set());
  const [managerMemberIds, setManagerMemberIds] = useState<Set<number>>(new Set());
  const selfNodeIdRef = useRef(selfNodeId);
  selfNodeIdRef.current = selfNodeId;
  const defaultSelectedGroupIdRef = useRef(defaultSelectedGroupId);
  defaultSelectedGroupIdRef.current = defaultSelectedGroupId;
  const selectedGroupIdRef = useRef<number | null>(defaultSelectedGroupId);
  const loadedGroupIdRef = useRef<number | null>(null);
  const pendingGroupIdRef = useRef<number | null>(null);

  const reloadGroups = useCallback(async () => {
    const id = selfNodeIdRef.current;
    if (id == null || id <= 0) {
      setGroups([]);
      return;
    }
    try {
      const result = await window.electronAPI.db.getContactGroups(id);
      setGroups(result);
    } catch (e: unknown) {
      console.error('mcL0741 [useContactGroups] reloadGroups failed: ' + errLikeToLogString(e));
    }
  }, []);

  useEffect(() => {
    setGroups([]);
    selectedGroupIdRef.current = defaultSelectedGroupId;
    setSelectedGroupIdState(defaultSelectedGroupId);
    setGroupMemberIds(new Set());
    setManagerMemberIds(new Set());
    loadedGroupIdRef.current = null;
    // Drop in-flight member loads so a late response cannot repopulate after reset.
    pendingGroupIdRef.current = null;
    void reloadGroups();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selfNodeId, defaultSelectedGroupId]);

  const setSelectedGroupId = useCallback((id: number | null) => {
    selectedGroupIdRef.current = id;
    setSelectedGroupIdState(id);
    setGroupMemberIds(new Set());
    pendingGroupIdRef.current = id;
    if (id != null && id > 0) {
      window.electronAPI.db
        .getContactGroupMembers(id)
        .then((ids) => {
          if (pendingGroupIdRef.current === id) {
            setGroupMemberIds(new Set(ids));
          }
        })
        .catch((e: unknown) => {
          console.error(
            'mcL0742 [useContactGroups] getContactGroupMembers failed: ' + errLikeToLogString(e),
          );
        });
    }
  }, []);

  const loadMembers = useCallback(async (groupId: number): Promise<boolean> => {
    loadedGroupIdRef.current = groupId;
    setManagerMemberIds(new Set());
    try {
      const ids = await window.electronAPI.db.getContactGroupMembers(groupId);
      if (loadedGroupIdRef.current !== groupId) return false;
      setManagerMemberIds(new Set(ids));
      return true;
    } catch (e: unknown) {
      if (loadedGroupIdRef.current === groupId) loadedGroupIdRef.current = null;
      throw e;
    }
  }, []);

  const createGroup = useCallback(
    async (name: string): Promise<number> => {
      const id = selfNodeIdRef.current;
      if (id == null || id <= 0) throw new Error('No selfNodeId');
      const groupId = await window.electronAPI.db.createContactGroup(id, name);
      await reloadGroups();
      return groupId;
    },
    [reloadGroups],
  );

  const updateGroup = useCallback(
    async (groupId: number, name: string): Promise<void> => {
      await window.electronAPI.db.updateContactGroup(groupId, name);
      await reloadGroups();
    },
    [reloadGroups],
  );

  const deleteGroup = useCallback(
    async (groupId: number): Promise<void> => {
      await window.electronAPI.db.deleteContactGroup(groupId);
      if (selectedGroupIdRef.current === groupId) {
        const nextDefault = defaultSelectedGroupIdRef.current;
        selectedGroupIdRef.current = nextDefault;
        pendingGroupIdRef.current = null;
        setSelectedGroupIdState(nextDefault);
        setGroupMemberIds(new Set());
      }
      if (loadedGroupIdRef.current === groupId) {
        loadedGroupIdRef.current = null;
        setManagerMemberIds(new Set());
      }
      await reloadGroups();
    },
    [reloadGroups],
  );

  const addMember = useCallback(
    async (groupId: number, contactNodeId: number): Promise<void> => {
      await window.electronAPI.db.addContactToGroup(groupId, contactNodeId);
      if (selectedGroupIdRef.current === groupId) {
        setGroupMemberIds((ids) => new Set([...ids, contactNodeId]));
      }
      if (loadedGroupIdRef.current === groupId) {
        setManagerMemberIds((ids) => new Set([...ids, contactNodeId]));
      }
      await reloadGroups();
    },
    [reloadGroups],
  );

  const removeMember = useCallback(
    async (groupId: number, contactNodeId: number): Promise<void> => {
      await window.electronAPI.db.removeContactFromGroup(groupId, contactNodeId);
      if (selectedGroupIdRef.current === groupId) {
        setGroupMemberIds((ids) => {
          const next = new Set(ids);
          next.delete(contactNodeId);
          return next;
        });
      }
      if (loadedGroupIdRef.current === groupId) {
        setManagerMemberIds((ids) => {
          const next = new Set(ids);
          next.delete(contactNodeId);
          return next;
        });
      }
      await reloadGroups();
    },
    [reloadGroups],
  );

  return {
    groups,
    selectedGroupId,
    groupMemberIds,
    managerMemberIds,
    setSelectedGroupId,
    createGroup,
    updateGroup,
    deleteGroup,
    addMember,
    removeMember,
    loadMembers,
    reloadGroups,
  };
}
