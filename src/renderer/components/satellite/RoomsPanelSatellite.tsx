import { type ComponentProps, useCallback, useMemo, useState } from 'react';

import RoomsPanel from '@/renderer/components/RoomsPanel';
import { buildRoomsSnapshot } from '@/renderer/lib/satellite/satelliteSnapshots';

import { SatellitePanelSlot } from './SatellitePanelSlot';

/** Keeps publishing room state while the rooms panel itself is docked in the pop-out. */
export default function RoomsPanelSatellite(props: ComponentProps<typeof RoomsPanel>) {
  const [selectedRoomId, setSelectedRoomId] = useState<number | null>(
    () => props.initialRoomTarget ?? null,
  );
  const onSelectedRoomIdChange = useCallback((roomId: number | null) => {
    setSelectedRoomId(roomId);
  }, []);
  const snapshot = useMemo(
    () =>
      buildRoomsSnapshot({
        identityId: props.identityId,
        myNodeNum: props.myNodeNum,
        isConnected: props.isConnected,
        connectionType: props.connectionType,
        selectedRoomId,
        nodes: props.nodes,
        messages: props.messages,
      }),
    [
      props.connectionType,
      props.identityId,
      props.isConnected,
      props.messages,
      props.myNodeNum,
      props.nodes,
      selectedRoomId,
    ],
  );
  return (
    <SatellitePanelSlot slot="rooms" snapshot={snapshot} active={props.isActive !== false}>
      {(windowActions) => (
        <RoomsPanel
          {...props}
          windowActions={windowActions}
          onSelectedRoomIdChange={onSelectedRoomIdChange}
        />
      )}
    </SatellitePanelSlot>
  );
}
