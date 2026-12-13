import { type ComponentProps, useCallback, useMemo, useState } from 'react';

import RoomsPanel from '@/renderer/components/RoomsPanel';
import { useMeshcoreRoomSessionRevision } from '@/renderer/hooks/useMeshcoreRoomSessionRevision';
import { meshcoreLoggedInRoomSessions } from '@/renderer/lib/meshcoreRoomSession';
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
  const roomSessionRevision = useMeshcoreRoomSessionRevision();
  const snapshot = useMemo(
    () =>
      buildRoomsSnapshot({
        identityId: props.identityId,
        myNodeNum: props.myNodeNum,
        isConnected: props.isConnected,
        connectionType: props.connectionType,
        selectedRoomId,
        sessions: meshcoreLoggedInRoomSessions(),
        nodes: props.nodes,
        messages: props.messages,
      }),
    // roomSessionRevision gates the module session map; the list itself is not React state.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- revision bumps meshcoreLoggedInRoomSessions()
    [
      props.connectionType,
      props.identityId,
      props.isConnected,
      props.messages,
      props.myNodeNum,
      props.nodes,
      roomSessionRevision,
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
