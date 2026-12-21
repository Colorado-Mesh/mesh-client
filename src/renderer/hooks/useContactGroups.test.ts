import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MESHCORE_BUILTIN_CONTACT_TYPE_CHAT } from '../lib/meshcoreContactGroupUtils';
import { type BuiltinContactGroupFilterId, useContactGroups } from './useContactGroups';

describe('useContactGroups', () => {
  beforeEach(() => {
    vi.mocked(window.electronAPI.db.getContactGroups).mockReset();
    vi.mocked(window.electronAPI.db.getContactGroups).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.deleteContactGroup).mockReset();
    vi.mocked(window.electronAPI.db.deleteContactGroup).mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.db.getContactGroupMembers).mockReset();
    vi.mocked(window.electronAPI.db.getContactGroupMembers).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.addContactToGroup).mockReset();
    vi.mocked(window.electronAPI.db.addContactToGroup).mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.db.removeContactFromGroup).mockReset();
    vi.mocked(window.electronAPI.db.removeContactFromGroup).mockResolvedValue(undefined);
  });

  it('defaults selectedGroupId to null when no default is passed', () => {
    const { result } = renderHook(() => useContactGroups(1));
    expect(result.current.selectedGroupId).toBeNull();
  });

  it('defaults selectedGroupId to MeshCore Chat type when provided', () => {
    const { result } = renderHook(() => useContactGroups(1, MESHCORE_BUILTIN_CONTACT_TYPE_CHAT));
    expect(result.current.selectedGroupId).toBe(MESHCORE_BUILTIN_CONTACT_TYPE_CHAT);
  });

  it('resets to defaultSelectedGroupId when selfNodeId changes', async () => {
    const { result, rerender } = renderHook(
      ({
        selfId,
        defaultId,
      }: {
        selfId: number | null;
        defaultId: BuiltinContactGroupFilterId | null;
      }) => useContactGroups(selfId, defaultId),
      {
        initialProps: {
          selfId: 1,
          defaultId: MESHCORE_BUILTIN_CONTACT_TYPE_CHAT,
        },
      },
    );

    act(() => {
      result.current.setSelectedGroupId(null);
    });
    expect(result.current.selectedGroupId).toBeNull();

    rerender({ selfId: 2, defaultId: MESHCORE_BUILTIN_CONTACT_TYPE_CHAT });
    await waitFor(() => {
      expect(result.current.selectedGroupId).toBe(MESHCORE_BUILTIN_CONTACT_TYPE_CHAT);
    });
  });

  it('resets to defaultSelectedGroupId when protocol default changes', async () => {
    interface Props {
      selfId: number | null;
      defaultId: BuiltinContactGroupFilterId | null;
    }
    const initialProps: Props = {
      selfId: 1,
      defaultId: MESHCORE_BUILTIN_CONTACT_TYPE_CHAT,
    };
    const { result, rerender } = renderHook(
      ({ selfId, defaultId }: Props) => useContactGroups(selfId, defaultId),
      { initialProps },
    );
    expect(result.current.selectedGroupId).toBe(MESHCORE_BUILTIN_CONTACT_TYPE_CHAT);

    rerender({ selfId: 1, defaultId: null });
    await waitFor(() => {
      expect(result.current.selectedGroupId).toBeNull();
    });
  });

  it('keeps the active filter members separate from the group manager membership', async () => {
    vi.mocked(window.electronAPI.db.getContactGroupMembers).mockImplementation((groupId: number) =>
      Promise.resolve(groupId === 10 ? [1, 2] : [3]),
    );
    const { result } = renderHook(() => useContactGroups(1));

    act(() => {
      result.current.setSelectedGroupId(10);
    });
    await waitFor(() => {
      expect([...result.current.groupMemberIds]).toEqual([1, 2]);
    });

    await act(async () => {
      await result.current.loadMembers(20);
    });
    expect([...result.current.managerMemberIds]).toEqual([3]);
    expect([...result.current.groupMemberIds]).toEqual([1, 2]);

    await act(async () => {
      await result.current.addMember(20, 4);
    });
    expect([...result.current.managerMemberIds]).toEqual([3, 4]);
    expect([...result.current.groupMemberIds]).toEqual([1, 2]);

    await act(async () => {
      await result.current.removeMember(10, 1);
    });
    expect([...result.current.groupMemberIds]).toEqual([2]);
    expect([...result.current.managerMemberIds]).toEqual([3, 4]);
  });

  it('reports a superseded member load as not applied', async () => {
    let resolveFirst: ((ids: number[]) => void) | undefined;
    vi.mocked(window.electronAPI.db.getContactGroupMembers).mockImplementation((groupId: number) =>
      groupId === 10
        ? new Promise<number[]>((resolve) => {
            resolveFirst = resolve;
          })
        : Promise.resolve([3]),
    );
    const { result } = renderHook(() => useContactGroups(1));
    let firstPromise: Promise<boolean> | undefined;
    act(() => {
      firstPromise = result.current.loadMembers(10);
    });
    await act(async () => {
      expect(await result.current.loadMembers(20)).toBe(true);
    });
    expect([...result.current.managerMemberIds]).toEqual([3]);
    await act(async () => {
      resolveFirst?.([1, 2]);
      expect(await firstPromise).toBe(false);
    });
    expect([...result.current.managerMemberIds]).toEqual([3]);
  });

  it('returns to defaultSelectedGroupId after deleting the selected custom group', async () => {
    vi.mocked(window.electronAPI.db.getContactGroups).mockResolvedValue([
      { group_id: 42, name: 'Team', member_count: 0 },
    ]);

    const { result } = renderHook(() => useContactGroups(1, MESHCORE_BUILTIN_CONTACT_TYPE_CHAT));

    await waitFor(() => {
      expect(result.current.groups).toHaveLength(1);
    });

    act(() => {
      result.current.setSelectedGroupId(42);
    });
    expect(result.current.selectedGroupId).toBe(42);

    await act(async () => {
      await result.current.deleteGroup(42);
    });

    expect(result.current.selectedGroupId).toBe(MESHCORE_BUILTIN_CONTACT_TYPE_CHAT);
    expect(window.electronAPI.db.deleteContactGroup).toHaveBeenCalledWith(42);
  });
});
