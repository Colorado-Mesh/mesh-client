import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import RoomsPanelSatellite from './RoomsPanelSatellite';

const probe = vi.hoisted(() => {
  const state: { snapshot: unknown; roomsProps: Record<string, unknown> } = {
    snapshot: null,
    roomsProps: {},
  };
  return state;
});

vi.mock('./SatellitePanelSlot', () => ({
  SatellitePanelSlot: ({
    snapshot,
    children,
  }: {
    snapshot: unknown;
    children: (windowActions: null) => ReactNode;
  }) => {
    probe.snapshot = snapshot;
    return <div>{children(null)}</div>;
  },
}));

vi.mock('@/renderer/components/RoomsPanel', () => ({
  default: function RoomsPanelProbe(props: Record<string, unknown>) {
    probe.roomsProps = props;
    return <div>rooms-probe</div>;
  },
}));

const baseProps = {
  nodes: new Map(),
  messages: [],
  myNodeNum: 1,
  isConnected: true,
  onLoginRoom: () => Promise.resolve(),
  onCancelRoomLogin: () => {},
  onLeaveRoom: () => Promise.resolve(),
  onSendRoomPost: () => Promise.resolve(),
};

describe('RoomsPanelSatellite selection', () => {
  it('publishes selectedRoomId and seeds the docked panel when selection changes', () => {
    const onSelectedRoomIdChange = vi.fn();
    const { rerender } = render(
      <RoomsPanelSatellite
        {...baseProps}
        selectedRoomId={null}
        onSelectedRoomIdChange={onSelectedRoomIdChange}
      />,
    );
    (probe.roomsProps.onSelectedRoomIdChange as (roomId: number | null) => void)(42);
    expect(onSelectedRoomIdChange).toHaveBeenCalledWith(42);

    rerender(
      <RoomsPanelSatellite
        {...baseProps}
        selectedRoomId={42}
        onSelectedRoomIdChange={onSelectedRoomIdChange}
      />,
    );
    expect(probe.snapshot).toMatchObject({ selectedRoomId: 42 });
    expect(probe.roomsProps.initialRoomTarget).toBe(42);
  });
});
