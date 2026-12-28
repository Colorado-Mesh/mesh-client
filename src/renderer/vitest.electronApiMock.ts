import { vi } from 'vitest';

import type { ElectronAPI, OutboxEntry, OutboxEntryInput } from '@/shared/electron-api.types';

const outboxMockRows: OutboxEntry[] = [];
let outboxMockIdSeq = 1;

/** Reset in-memory outbox rows between renderer-ui tests. */
export function resetElectronAPIOutboxMock(): void {
  outboxMockRows.length = 0;
  outboxMockIdSeq = 1;
}

function makeOutboxMockRow(entry: OutboxEntryInput): OutboxEntry {
  const now = Date.now();
  return {
    id: outboxMockIdSeq++,
    attemptCount: 0,
    createdAt: now,
    updatedAt: now,
    ...entry,
    priority: entry.priority === 'emergency' ? 'emergency' : 'normal',
  };
}

/** Full typed electronAPI stub for renderer-ui tests (extracted from setup for reuse). */
export function createElectronAPIMock(): ElectronAPI {
  const secureSecrets = new Map<string, string>();
  const saveMeshcoreMessage = vi.fn().mockResolvedValue(undefined);
  // Coalesced Vitest path prefers the batch IPC; fan out so single-row asserts keep working.
  const saveMeshcoreMessages = vi.fn().mockImplementation(async (rows: unknown[]) => {
    for (const row of rows) {
      await saveMeshcoreMessage(row);
    }
    return { changes: rows.length };
  });
  const saveMeshcoreMessagesSync = vi.fn().mockImplementation((rows: unknown[]) => {
    for (const row of rows) {
      void saveMeshcoreMessage(row);
    }
    return { ok: true, changes: rows.length };
  });
  return {
    beacon: {
      connect: vi.fn().mockResolvedValue({ ok: true }),
      disconnect: vi.fn().mockResolvedValue(undefined),
      onUpdate: vi.fn().mockReturnValue(() => {}),
    },
    connectionPreflight: {
      runPreflight: vi.fn().mockResolvedValue({ ok: false, error: 'failed' }),
      onSubnetMismatch: vi.fn().mockReturnValue(() => {}),
    },
    reachCheck: {
      bootstrap: vi.fn().mockResolvedValue({ ok: false, error: 'network' }),
      createSession: vi.fn().mockResolvedValue({ ok: false, error: 'network' }),
      getSession: vi.fn().mockResolvedValue({ ok: false, error: 'network' }),
    },
    liveMap: {
      available: true,
      open: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      getOpen: vi.fn().mockResolvedValue([]),
      publish: vi.fn(),
      onState: vi.fn().mockReturnValue(() => {}),
      onNodeSelected: vi.fn().mockReturnValue(() => {}),
      init: vi.fn().mockResolvedValue(null),
      onSnapshot: vi.fn().mockReturnValue(() => {}),
      reportView: vi.fn(),
      selectNode: vi.fn(),
      setAlwaysOnTop: vi.fn().mockResolvedValue(false),
      dock: vi.fn().mockResolvedValue(undefined),
    },
    satellitePanel: {
      available: true,
      open: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      getOpen: vi.fn().mockResolvedValue([]),
      publish: vi.fn(),
      onState: vi.fn().mockReturnValue(() => {}),
      onCommand: vi.fn().mockReturnValue(() => {}),
      init: vi.fn().mockResolvedValue(null),
      onSnapshot: vi.fn().mockReturnValue(() => {}),
      command: vi.fn(),
      commandWithAck: vi.fn().mockResolvedValue({ ok: true }),
      ackCommand: vi.fn(),
      setAlwaysOnTop: vi.fn().mockResolvedValue(false),
      dock: vi.fn().mockResolvedValue(undefined),
    },
    ai: {
      getHistory: vi.fn().mockResolvedValue([]),
      getStatus: vi.fn().mockResolvedValue({ enabled: false }),
      setEnabled: vi.fn(),
      probeOsAi: vi.fn(),
      setConfig: vi.fn(),
      testConfig: vi.fn(),
      listEndpointModels: vi.fn(),
      listLocalModels: vi.fn(),
      installLocalModel: vi.fn(),
      cancelLocalModel: vi.fn(),
      removeLocalModel: vi.fn(),
      selectLocalModel: vi.fn(),
      ensureMlxHelper: vi.fn(),
      summarize: vi.fn(),
      cancel: vi.fn(),
      onSummaryChunk: vi.fn().mockReturnValue(() => {}),
      onSummaryDone: vi.fn().mockReturnValue(() => {}),
      onSummaryError: vi.fn().mockReturnValue(() => {}),
      onModelProgress: vi.fn().mockReturnValue(() => {}),
      onStatusChanged: vi.fn().mockReturnValue(() => {}),
    },
    translation: {
      getStatus: vi.fn().mockResolvedValue({
        enabled: false,
        packs: [],
        progress: [],
        diskBytes: 0,
        libre: { enabled: false, url: '', hasApiKey: false },
      }),
      setEnabled: vi.fn(),
      translate: vi.fn(),
      detect: vi.fn(),
      listPacks: vi.fn(),
      installPack: vi.fn(),
      cancelInstall: vi.fn(),
      deletePack: vi.fn(),
      removeAll: vi.fn(),
      setLibreConfig: vi.fn(),
      testLibreConfig: vi.fn(),
      onPackProgress: vi.fn().mockReturnValue(() => {}),
    },
    db: {
      // Existing install: renderer tests never see the first-run picker unless they opt in.
      wasCreatedThisLaunch: vi.fn().mockResolvedValue(false),
      claimLegacyMtMcIdentity: vi.fn().mockResolvedValue({ messages: 0, contacts: 0 }),
      getIncidents: vi.fn().mockResolvedValue({ incidents: {}, resolvedTombstones: {} }),
      saveIncidents: vi.fn().mockResolvedValue(undefined),
      seedIncidents: vi.fn().mockResolvedValue({ incidents: {}, resolvedTombstones: {} }),
      listScheduledBroadcasts: vi.fn().mockResolvedValue([]),
      saveScheduledBroadcast: vi
        .fn()
        .mockImplementation(
          (input: {
            slot: number;
            label?: string;
            text?: string;
            enabled?: boolean;
            interval?: string;
            timeOfDayMin?: number;
            weekday?: number | null;
            dayOfMonth?: number | null;
            anchorYmd?: string | null;
            nextDueAt?: number | null;
            lastAttemptAt?: number | null;
            lastResult?: unknown;
            targets?: unknown[];
          }) =>
            Promise.resolve({
              slot: input.slot,
              label: input.label ?? '',
              text: input.text ?? '',
              enabled: input.enabled ?? false,
              interval: input.interval ?? 'weekly',
              timeOfDayMin: input.timeOfDayMin ?? 540,
              weekday: input.weekday ?? null,
              dayOfMonth: input.dayOfMonth ?? null,
              anchorYmd: input.anchorYmd ?? null,
              nextDueAt: input.nextDueAt ?? null,
              lastAttemptAt: input.lastAttemptAt ?? null,
              lastResult: input.lastResult ?? null,
              targets: input.targets ?? [],
              updatedAt: Date.now(),
            }),
        ),
      deleteScheduledBroadcast: vi.fn().mockResolvedValue(undefined),
      clearScheduledBroadcasts: vi.fn().mockResolvedValue(undefined),
      claimScheduledBroadcastDue: vi.fn().mockResolvedValue({ claimed: true }),
      setScheduledBroadcastResult: vi.fn().mockResolvedValue(undefined),
      listTeamMembers: vi.fn().mockResolvedValue([]),
      allocateTeamUnitId: vi.fn().mockResolvedValue(1),
      upsertTeamMember: vi
        .fn()
        .mockImplementation(
          (input: {
            unitId: number;
            callsign: string;
            role?: string | null;
            isSelf?: boolean;
            onRoster?: boolean;
          }) =>
            Promise.resolve({
              unitId: input.unitId,
              callsign: input.callsign,
              role: input.role ?? null,
              isSelf: input.isSelf ?? false,
              onRoster: input.onRoster ?? false,
              createdAt: Date.now(),
              updatedAt: Date.now(),
              links: [],
            }),
        ),
      deleteTeamMember: vi.fn().mockResolvedValue(undefined),
      setTeamMemberLink: vi
        .fn()
        .mockImplementation(
          (input: {
            unitId: number;
            protocol: string;
            durableKey: string;
            nodeId?: number | null;
            longName?: string | null;
            identityId?: string | null;
            onRoster?: boolean;
          }) =>
            Promise.resolve({
              unitId: input.unitId,
              callsign: 'mock',
              role: null,
              isSelf: false,
              onRoster: input.onRoster === true,
              createdAt: Date.now(),
              updatedAt: Date.now(),
              links: [
                {
                  protocol: input.protocol,
                  durableKey: input.durableKey,
                  nodeId: input.nodeId ?? null,
                  longName: input.longName ?? null,
                  identityId: input.identityId ?? null,
                  onRoster: input.onRoster === true,
                },
              ],
            }),
        ),
      setTeamMemberLinkRoster: vi
        .fn()
        .mockImplementation(
          (input: { unitId: number; protocol: string; durableKey: string; onRoster: boolean }) =>
            Promise.resolve({
              unitId: input.unitId,
              callsign: 'mock',
              role: null,
              isSelf: false,
              onRoster: input.onRoster,
              createdAt: Date.now(),
              updatedAt: Date.now(),
              links: [
                {
                  protocol: input.protocol,
                  durableKey: input.durableKey,
                  nodeId: null,
                  longName: null,
                  identityId: null,
                  onRoster: input.onRoster,
                },
              ],
            }),
        ),
      removeTeamMemberLink: vi.fn().mockImplementation((unitId: number) =>
        Promise.resolve({
          unitId,
          callsign: 'mock',
          role: null,
          isSelf: false,
          onRoster: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          links: [],
        }),
      ),
      clearTeamMembers: vi.fn().mockResolvedValue(undefined),
      saveMessage: vi.fn().mockResolvedValue(undefined),
      getMessages: vi.fn().mockResolvedValue([]),
      getMeshtasticIdentityHydration: vi.fn().mockResolvedValue({
        nodes: [],
        meshcoreContacts: [],
        messages: [],
      }),
      listMeshtasticDmPeers: vi.fn().mockResolvedValue([]),
      saveNode: vi.fn().mockResolvedValue(undefined),
      saveNodes: vi.fn().mockResolvedValue({ saved: 0, dropped: 0 }),
      saveNodePath: vi.fn().mockResolvedValue(undefined),
      migrateMeshtasticNodeNum: vi.fn().mockResolvedValue({ migrated: false, messagesUpdated: 0 }),
      getNodes: vi.fn().mockResolvedValue([]),
      countNodes: vi.fn().mockResolvedValue(0),
      countNodeListRows: vi.fn().mockResolvedValue(0),
      getNodeById: vi.fn().mockResolvedValue(null),
      getNodesByIds: vi.fn().mockResolvedValue([]),
      clearMessages: vi.fn().mockResolvedValue(undefined),
      clearNodes: vi.fn().mockResolvedValue(undefined),
      deleteNode: vi.fn().mockResolvedValue(undefined),
      updateMessageStatus: vi.fn().mockResolvedValue(undefined),
      exportDb: vi.fn().mockResolvedValue(undefined),
      importDb: vi.fn().mockResolvedValue(undefined),
      deleteNodesByAge: vi.fn().mockResolvedValue(0),
      deleteNodesNeverHeard: vi.fn().mockResolvedValue(0),
      pruneNodesByCount: vi.fn().mockResolvedValue({ changes: 0 }),
      pruneMessagesByCount: vi.fn().mockResolvedValue({ changes: 0 }),
      pruneMeshcoreMessagesByCount: vi.fn().mockResolvedValue({ changes: 0 }),
      pruneMeshcomMessagesByCount: vi.fn().mockResolvedValue({ changes: 0 }),
      pruneMeshcomContactsByCount: vi.fn().mockResolvedValue({ changes: 0 }),
      pruneReticulumMessagesByCount: vi.fn().mockResolvedValue({ changes: 0 }),
      listRrcMessages: vi.fn().mockResolvedValue([]),
      insertRrcMessage: vi.fn().mockResolvedValue({ changes: 1 }),
      listRrcNicks: vi.fn().mockResolvedValue([]),
      upsertRrcNick: vi.fn().mockResolvedValue({ changes: 1 }),
      deleteRrcMessagesByRoom: vi.fn().mockResolvedValue({ changes: 0 }),
      pruneRrcMessagesByCount: vi.fn().mockResolvedValue({ changes: 0 }),
      pruneRrcMessagesByAge: vi.fn().mockResolvedValue({ changes: 0 }),
      pruneReticulumDestinationsByCount: vi.fn().mockResolvedValue({ changes: 0 }),
      deleteReticulumDestinationsByAge: vi.fn().mockResolvedValue({ changes: 0 }),
      pruneReticulumIdentityActivityByAge: vi.fn().mockResolvedValue({ changes: 0 }),
      deleteNodesBatch: vi.fn().mockResolvedValue(0),
      clearMessagesByChannel: vi.fn().mockResolvedValue(undefined),
      clearMeshtasticDmMessages: vi.fn().mockResolvedValue({ changes: 0 }),
      backfillChannelKeys: vi.fn().mockResolvedValue({ changes: 0 }),
      getMessageChannels: vi.fn().mockResolvedValue([]),
      setNodeFavorited: vi.fn().mockResolvedValue(undefined),
      getNodeNote: vi.fn().mockResolvedValue(null),
      setNodeNote: vi.fn().mockResolvedValue(undefined),
      recordRendererMemorySample: vi.fn().mockResolvedValue(undefined),
      annotateRendererMemorySample: vi.fn().mockResolvedValue(undefined),
      getRendererMemorySampleSummary: vi.fn().mockResolvedValue({
        count: 0,
        firstAt: null,
        lastAt: null,
        minBytes: null,
        maxBytes: null,
        spanMs: null,
        samples: [],
      }),
      onRendererMemoryAutoSample: vi.fn().mockReturnValue(() => {}),
      deleteNodesBySource: vi.fn().mockResolvedValue(0),
      migrateRfStubNodes: vi.fn().mockResolvedValue(0),
      deleteNodesWithoutLongname: vi.fn().mockResolvedValue(0),
      prunePositionHistory: vi.fn().mockResolvedValue(0),
      prunePositionHistoryPerNode: vi.fn().mockResolvedValue(0),
      clearNodePositions: vi.fn().mockResolvedValue(undefined),
      updateMessageReceivedVia: vi.fn().mockResolvedValue(undefined),
      updateMessagePacketId: vi.fn().mockResolvedValue(undefined),
      getMeshcoreMessages: vi.fn().mockResolvedValue([]),
      getMeshcoreMessagesForHydration: vi.fn().mockResolvedValue([]),
      getMeshcoreIdentityHydration: vi.fn().mockResolvedValue({
        contacts: [],
        nodes: [],
        hopHistory: [],
        messages: [],
      }),
      listMeshcoreDmPeers: vi.fn().mockResolvedValue([]),
      getReticulumMessages: vi.fn().mockResolvedValue([]),
      searchReticulumMessages: vi.fn().mockResolvedValue([]),
      deleteReticulumMessage: vi.fn().mockResolvedValue({ changes: 1 }),
      clearReticulumMessages: vi.fn().mockResolvedValue({ changes: 0 }),
      clearReticulumDmMessages: vi.fn().mockResolvedValue({ changes: 0 }),
      clearReticulumContactDestinations: vi.fn().mockResolvedValue({ changes: 0 }),
      saveReticulumMessage: vi.fn().mockResolvedValue(undefined),
      markStaleReticulumOutbound: vi.fn().mockResolvedValue({ changes: 0 }),
      vacuumReticulumTables: vi.fn().mockResolvedValue({ ok: true }),
      runMaintenance: vi.fn().mockResolvedValue({ ok: true, durationMs: 0 }),
      getReticulumDestinations: vi.fn().mockResolvedValue([]),
      setReticulumDestinationVerified: vi.fn().mockResolvedValue({ changes: 1 }),
      deleteReticulumDestination: vi.fn().mockResolvedValue({ changes: 1 }),
      upsertReticulumDestination: vi.fn().mockResolvedValue(undefined),
      getBlockedContacts: vi.fn().mockResolvedValue([]),
      blockContact: vi.fn().mockResolvedValue({ changes: 1 }),
      unblockContact: vi.fn().mockResolvedValue({ changes: 1 }),
      exportBlockedContacts: vi.fn().mockResolvedValue([]),
      importBlockedContacts: vi.fn().mockResolvedValue({ imported: 0, skipped: 0 }),
      getReticulumIdentityActivity: vi.fn().mockResolvedValue([]),
      getReticulumIdentityActivityByIdentity: vi.fn().mockResolvedValue([]),
      upsertReticulumIdentityActivity: vi.fn().mockResolvedValue({ changes: 1 }),
      upsertReticulumIdentityActivityBatch: vi.fn().mockResolvedValue({ changes: 1 }),
      listReticulumRemoteAddresses: vi.fn().mockResolvedValue([]),
      upsertReticulumRemoteAddress: vi.fn().mockResolvedValue({ changes: 1 }),
      deleteReticulumRemoteAddress: vi.fn().mockResolvedValue({ changes: 1 }),
      listReticulumInboundPolicy: vi.fn().mockResolvedValue([]),
      upsertReticulumInboundPolicy: vi.fn().mockResolvedValue({ changes: 1 }),
      deleteReticulumInboundPolicy: vi.fn().mockResolvedValue({ changes: 1 }),
      searchMessages: vi.fn().mockResolvedValue([]),
      searchMeshcoreMessages: vi.fn().mockResolvedValue([]),
      getMeshcoreContacts: vi.fn().mockResolvedValue([]),
      getMeshcomMessages: vi.fn().mockResolvedValue([]),
      searchMeshcomMessages: vi.fn().mockResolvedValue([]),
      getMeshcomMessageChannels: vi.fn().mockResolvedValue([]),
      clearMeshcomMessages: vi.fn().mockResolvedValue({ changes: 0 }),
      clearMeshcomMessagesByChannel: vi.fn().mockResolvedValue({ changes: 0 }),
      clearMeshcomDmMessages: vi.fn().mockResolvedValue({ changes: 0 }),
      saveMeshcomMessage: vi.fn().mockResolvedValue({ changes: 1 }),
      updateMeshcomMessageStatus: vi.fn().mockResolvedValue({ changes: 1 }),
      rebindMeshcomIdentity: vi.fn().mockResolvedValue({ changes: 0 }),
      getMeshcomContacts: vi.fn().mockResolvedValue([]),
      getMeshcomDbDegraded: vi.fn().mockResolvedValue({ degraded: false }),
      saveMeshcomContact: vi.fn().mockResolvedValue({ changes: 1 }),
      deleteMeshcomContact: vi.fn().mockResolvedValue({ changes: 1 }),
      clearMeshcomContacts: vi.fn().mockResolvedValue({ changes: 0 }),
      saveMeshcoreMessage,
      saveMeshcoreMessages,
      saveMeshcoreMessagesSync,
      deleteUnresolvedMeshcoreRoomMessage: vi.fn().mockResolvedValue({ changes: 0 }),
      updateMeshcoreMessageSender: vi.fn().mockResolvedValue(undefined),
      saveMeshcoreContact: vi.fn().mockResolvedValue(undefined),
      saveMeshcoreContactsBatch: vi.fn().mockResolvedValue(0),
      updateMeshcoreContactRfTransport: vi.fn().mockResolvedValue(undefined),
      updateMeshcoreContactAdvert: vi.fn().mockResolvedValue(undefined),
      forgetMeshcoreContactAdvert: vi.fn().mockResolvedValue({ changes: 1 }),
      updateMeshcoreContactType: vi.fn().mockResolvedValue(undefined),
      updateMeshcoreContactLastRf: vi.fn().mockResolvedValue(undefined),
      updateMeshcoreMessageStatus: vi.fn().mockResolvedValue(undefined),
      deleteFailedOutboundMessage: vi.fn().mockResolvedValue({ changes: 0 }),
      updateMeshcoreMessageStatusByKey: vi.fn().mockResolvedValue({ changes: 1 }),
      deleteMeshcoreContact: vi.fn().mockResolvedValue(undefined),
      clearMeshcoreMessages: vi.fn().mockResolvedValue(undefined),
      getMeshcoreMessageChannels: vi.fn().mockResolvedValue([]),
      clearMeshcoreMessagesByChannel: vi.fn().mockResolvedValue(undefined),
      clearMeshcoreDmMessages: vi.fn().mockResolvedValue({ changes: 0 }),
      clearMeshcoreContacts: vi.fn().mockResolvedValue(undefined),
      clearAllProfilesChatHistory: vi.fn().mockResolvedValue({ changes: 0 }),
      deleteMeshcoreContactsNeverAdvertised: vi.fn().mockResolvedValue(0),
      deleteMeshcoreContactsByAge: vi.fn().mockResolvedValue(0),
      pruneMeshcoreContactsByCount: vi.fn().mockResolvedValue({ changes: 0 }),
      clearMeshcoreRepeaters: vi.fn().mockResolvedValue(undefined),
      clearMeshcoreRooms: vi.fn().mockResolvedValue(undefined),
      markAllMeshcoreContactsOffRadio: vi.fn().mockResolvedValue(undefined),
      getMeshcoreContactCount: vi.fn().mockResolvedValue(0),
      deleteMeshcoreContactsWithoutPubkey: vi
        .fn()
        .mockResolvedValue({ deleted: 0, excludedStubCount: 0 }),
      offloadAllMeshcoreContacts: vi.fn().mockResolvedValue(0),
      markMeshcoreContactOffRadio: vi.fn().mockResolvedValue({ changes: 0 }),
      getMeshcoreContactById: vi.fn().mockResolvedValue(null),
      updateMeshcoreContactNickname: vi.fn().mockResolvedValue(undefined),
      updateMeshcoreContactFavorited: vi.fn().mockResolvedValue(undefined),
      savePositionHistory: vi.fn().mockResolvedValue(undefined),
      getPositionHistory: vi.fn().mockResolvedValue([]),
      clearPositionHistory: vi.fn().mockResolvedValue(undefined),
      saveEnvironmentTelemetry: vi.fn().mockResolvedValue({ changes: 1 }),
      getEnvironmentTelemetry: vi.fn().mockResolvedValue([]),
      claimLegacyEnvironmentTelemetryIdentity: vi.fn().mockResolvedValue({ changes: 0 }),
      clearEnvironmentTelemetry: vi.fn().mockResolvedValue({ changes: 0 }),
      pruneEnvironmentTelemetry: vi.fn().mockResolvedValue(0),
      saveRadioHealthSample: vi.fn().mockResolvedValue({ changes: 1 }),
      getRadioHealthSamples: vi.fn().mockResolvedValue([]),
      clearRadioHealth: vi.fn().mockResolvedValue({ changes: 0 }),
      pruneRadioHealth: vi.fn().mockResolvedValue(0),
      saveLinkTestRun: vi.fn().mockResolvedValue({ id: 1 }),
      saveLinkTestRunSync: vi.fn().mockReturnValue({ id: 1 }),
      getLinkTestRuns: vi.fn().mockResolvedValue([]),
      clearLinkTestRuns: vi.fn().mockResolvedValue({ changes: 0 }),
      probeWadameshConsole: vi.fn().mockResolvedValue({ ok: false }),
      openWadameshConsole: vi.fn().mockResolvedValue({ ok: false }),
      wadameshWebSettingsConnect: vi.fn().mockResolvedValue({ ok: false, status: 'error' }),
      wadameshWebSettingsCode: vi.fn().mockResolvedValue({ ok: false, status: 'error' }),
      wadameshWebSettingsRequest: vi.fn().mockResolvedValue({ ok: false, error: 'not mocked' }),
      saveMeshcoreHopHistory: vi.fn().mockResolvedValue(true),
      getMeshcoreHopHistory: vi.fn().mockResolvedValue(null),
      getAllMeshcoreHopHistory: vi.fn().mockResolvedValue([]),
      saveMeshcoreTraceHistory: vi.fn().mockResolvedValue(true),
      getMeshcoreTraceHistory: vi.fn().mockResolvedValue([]),
      pruneMeshcorePathHistory: vi.fn().mockResolvedValue(true),
      upsertMeshcorePathHistory: vi.fn().mockResolvedValue(true),
      recordMeshcorePathOutcome: vi.fn().mockResolvedValue(true),
      getMeshcorePathHistory: vi.fn().mockResolvedValue([]),
      getAllMeshcorePathHistory: vi.fn().mockResolvedValue([]),
      deleteMeshcorePathHistoryForNode: vi.fn().mockResolvedValue(true),
      deleteAllMeshcorePathHistory: vi.fn().mockResolvedValue(true),
      getContactGroups: vi.fn().mockResolvedValue([]),
      createContactGroup: vi.fn().mockResolvedValue(1),
      updateContactGroup: vi.fn().mockResolvedValue(undefined),
      deleteContactGroup: vi.fn().mockResolvedValue(undefined),
      addContactToGroup: vi.fn().mockResolvedValue(undefined),
      removeContactFromGroup: vi.fn().mockResolvedValue(undefined),
      getContactGroupMembers: vi.fn().mockResolvedValue([]),
    },
    mqtt: {
      connect: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn().mockResolvedValue(undefined),
      powerResume: vi.fn().mockResolvedValue(undefined),
      powerSuspend: vi.fn().mockResolvedValue(undefined),
      onStatus: vi.fn().mockReturnValue(() => {}),
      onError: vi.fn().mockReturnValue(() => {}),
      onWarning: vi.fn().mockReturnValue(() => {}),
      onNodeUpdate: vi.fn().mockReturnValue(() => {}),
      onMessage: vi.fn().mockReturnValue(() => {}),
      onBrokerRaw: vi.fn().mockReturnValue(() => {}),
      onTraceRouteReply: vi.fn().mockReturnValue(() => {}),
      onClientId: vi.fn().mockReturnValue(() => {}),
      getClientId: vi.fn().mockResolvedValue(''),
      getLinkStats: vi.fn().mockResolvedValue(null),
      getAggregatedLinkStats: vi.fn().mockResolvedValue(null),
      setBrokerRawInterest: vi.fn().mockResolvedValue(0),
      getCachedNodes: vi.fn().mockResolvedValue([]),
      getChannelNameToIndex: vi.fn().mockResolvedValue({}),
      updateChannelKeys: vi.fn().mockResolvedValue(undefined),
      updateTopicPrefix: vi.fn().mockResolvedValue(undefined),
      publish: vi.fn().mockResolvedValue(1),
      publishProxy: vi.fn().mockResolvedValue(undefined),
      publishNodeInfo: vi.fn().mockResolvedValue(1),
      publishPosition: vi.fn().mockResolvedValue(1),
      publishWaypoint: vi.fn().mockResolvedValue(1),
      publishMeshcore: vi.fn().mockResolvedValue(undefined),
      publishMeshcorePacketLog: vi.fn().mockResolvedValue(undefined),
      setMeshcoreObserver: vi.fn().mockResolvedValue(undefined),
      getMeshcoreObserverState: vi.fn().mockResolvedValue({
        active: false,
        packetsShared: 0,
        lastPacketAt: null,
        lastStatusAt: null,
        servers: {},
      }),
      onMeshcoreChat: vi.fn().mockReturnValue(() => {}),
      refreshMeshcoreToken: vi.fn().mockResolvedValue(null),
      updateMeshcoreToken: vi.fn().mockResolvedValue(undefined),
      onRequestTokenRefresh: vi.fn().mockReturnValue(() => {}),
    },
    onGattAdapterState: vi.fn().mockReturnValue(() => {}),
    onGattDeviceDiscovered: vi.fn().mockReturnValue(() => {}),
    onGattLinkRssi: vi.fn().mockReturnValue(() => {}),
    onGattConnected: vi.fn().mockReturnValue(() => {}),
    onGattDisconnected: vi.fn().mockReturnValue(() => {}),
    onGattConnectAborted: vi.fn().mockReturnValue(() => {}),
    onGattIssue: vi.fn().mockReturnValue(() => {}),
    onBleCoexistenceReleased: vi.fn().mockReturnValue(() => {}),
    onGattFromRadio: vi.fn().mockReturnValue(() => {}),
    startGattScanning: vi.fn().mockResolvedValue({ ok: true }),
    stopGattScanning: vi.fn().mockResolvedValue(undefined),
    connectGatt: vi.fn().mockResolvedValue({ ok: true }),
    disconnectGatt: vi.fn().mockResolvedValue(undefined),
    releaseGattBleCentral: vi.fn().mockResolvedValue(undefined),
    clearGattBondRecoveryExclusive: vi.fn().mockResolvedValue(undefined),
    isGattConnected: vi.fn().mockResolvedValue(true),
    gattToRadio: vi.fn().mockResolvedValue(undefined),
    gattPairState: vi.fn().mockResolvedValue({ ok: false, code: 'unsupported', error: 'mock' }),
    gattPair: vi.fn().mockResolvedValue({ ok: false, code: 'unsupported', error: 'mock' }),
    gattSubmitPairPin: vi.fn().mockResolvedValue({ ok: false, code: 'unsupported', error: 'mock' }),
    gattUnpair: vi.fn().mockResolvedValue({ ok: false, code: 'unsupported', error: 'mock' }),
    onSerialPortsDiscovered: vi.fn().mockReturnValue(() => {}),
    selectSerialPort: vi.fn(),
    cancelSerialSelection: vi.fn(),
    clearSessionData: vi.fn().mockResolvedValue(undefined),
    getGpsFix: vi.fn().mockResolvedValue({ lat: 0, lon: 0, source: 'ip' }),
    update: {
      check: vi.fn().mockResolvedValue(undefined),
      download: vi.fn().mockResolvedValue(undefined),
      install: vi.fn().mockResolvedValue(undefined),
      openReleases: vi.fn().mockResolvedValue(undefined),
      onAvailable: vi.fn().mockReturnValue(() => {}),
      onNotAvailable: vi.fn().mockReturnValue(() => {}),
      onChecking: vi.fn().mockReturnValue(() => {}),
      onProgress: vi.fn().mockReturnValue(() => {}),
      onDownloaded: vi.fn().mockReturnValue(() => {}),
      onError: vi.fn().mockReturnValue(() => {}),
      onOffline: vi.fn().mockReturnValue(() => {}),
    },
    serviceAnnouncements: {
      fetch: vi.fn().mockResolvedValue({ status: 'ok', announcements: [] }),
      openUrl: vi.fn().mockResolvedValue(true),
    },
    mapOverlays: {
      import: vi.fn().mockResolvedValue({ ok: false, code: 'cancelled' }),
    },
    offlineMaps: {
      estimate: vi.fn().mockResolvedValue({ tileCount: 0, sizeEstimateBytes: 0, withinCaps: true }),
      download: vi.fn().mockResolvedValue({ jobId: 'test-job' }),
      cancel: vi.fn().mockResolvedValue({ cancelled: true }),
      status: vi.fn().mockResolvedValue({
        activeJobs: [],
        stats: { tileCount: 0, diskBytes: 0 },
        regions: [],
        sources: {},
      }),
      clear: vi.fn().mockResolvedValue({ ok: true }),
      custom: {
        list: vi.fn().mockResolvedValue([]),
        addXyz: vi.fn().mockResolvedValue({ ok: false, code: 'io' }),
        setAllowOfflineDownload: vi.fn().mockResolvedValue({ ok: false, code: 'io' }),
        remove: vi.fn().mockResolvedValue({ ok: true }),
        pickMbtiles: vi.fn().mockResolvedValue({ ok: false, code: 'cancelled' }),
        importMbtiles: vi.fn().mockResolvedValue({ ok: false, code: 'io' }),
        pickPmtiles: vi.fn().mockResolvedValue({ ok: false, code: 'cancelled' }),
        importPmtiles: vi.fn().mockResolvedValue({ ok: false, code: 'io' }),
      },
      onProgress: vi.fn().mockReturnValue(() => {}),
      onDone: vi.fn().mockReturnValue(() => {}),
      onError: vi.fn().mockReturnValue(() => {}),
    },
    notifyDeviceConnected: vi.fn(),
    notifyDeviceDisconnected: vi.fn(),
    setTrayUnread: vi.fn(),
    quitApp: vi.fn().mockResolvedValue(undefined),
    restartApp: vi.fn().mockResolvedValue(undefined),
    notify: {
      show: vi.fn().mockResolvedValue(undefined),
    },
    getPlatform: vi.fn().mockReturnValue('linux'),
    showEmojiPanel: vi.fn().mockResolvedValue(undefined),
    media: {
      ensureMicrophoneAccess: vi.fn().mockResolvedValue({ granted: true, status: 'granted' }),
      ensureCameraAccess: vi.fn().mockResolvedValue({ granted: true, status: 'granted' }),
    },
    clipboard: {
      writeText: vi.fn().mockResolvedValue(undefined),
      readText: vi.fn().mockResolvedValue(''),
    },
    secureSecrets: {
      status: vi.fn().mockResolvedValue({ available: true, persistent: true }),
      list: vi.fn(() => Promise.resolve([...secureSecrets.keys()])),
      getAll: vi.fn(() => Promise.resolve(Object.fromEntries(secureSecrets))),
      get: vi.fn((key: string) => Promise.resolve(secureSecrets.get(key) ?? null)),
      set: vi.fn((key: string, value: string) => {
        secureSecrets.set(key, value);
        return Promise.resolve({ available: true, persistent: true, verified: true });
      }),
      remove: vi.fn((key: string) => {
        secureSecrets.delete(key);
        return Promise.resolve();
      }),
      migrateLegacyIdentityCiphertext: vi.fn((ciphertext: string) => {
        if (!ciphertext.startsWith('enc:')) {
          return Promise.resolve({ available: true, persistent: true, verified: false });
        }
        secureSecrets.set('meshcore:identity', ciphertext.slice(4));
        return Promise.resolve({ available: true, persistent: true, verified: true });
      }),
      migrateLegacyBackupCiphertext: vi.fn(
        (
          protocol: 'meshcore' | 'meshtastic',
          id: number,
          _format: 'per-node' | 'meshtastic-single',
          ciphertext: string,
        ) => {
          if (!ciphertext.startsWith('enc:')) {
            return Promise.resolve({ available: true, persistent: true, verified: false });
          }
          const key = `backup:${protocol}:${String(id >>> 0)}`;
          const candidate = ciphertext.slice(4);
          const existing = secureSecrets.get(key);
          if (existing != null) {
            const existingPayload = JSON.parse(existing) as {
              publicKey?: unknown;
              privateKey?: unknown;
            };
            const candidatePayload = JSON.parse(candidate) as {
              publicKey?: unknown;
              privateKey?: unknown;
            };
            if (
              existingPayload.publicKey !== candidatePayload.publicKey ||
              existingPayload.privateKey !== candidatePayload.privateKey
            ) {
              return Promise.reject(new Error('secureSecrets: conflicting legacy backup'));
            }
          } else {
            secureSecrets.set(key, candidate);
          }
          return Promise.resolve({ available: true, persistent: true, verified: true });
        },
      ),
    },
    notificationSounds: {
      choose: vi.fn().mockResolvedValue(null),
      save: vi.fn().mockResolvedValue({ id: 'a'.repeat(64), name: 'tone.wav' }),
      read: vi.fn().mockResolvedValue(null),
      playWav: vi.fn().mockResolvedValue(undefined),
      stopWav: vi.fn().mockResolvedValue(undefined),
    },
    appSettings: {
      getLoginItem: vi.fn().mockResolvedValue({ openAtLogin: false }),
      setLoginItem: vi.fn().mockResolvedValue(undefined),
      getAll: vi.fn().mockResolvedValue({}),
      set: vi.fn().mockResolvedValue({ changes: 1 }),
      remove: vi.fn().mockResolvedValue({ changes: 1 }),
    },
    onPowerSuspend: vi.fn().mockReturnValue(() => {}),
    onPowerResume: vi.fn().mockReturnValue(() => {}),
    sendRendererHeartbeat: vi.fn().mockResolvedValue(undefined),
    getProcessUptimeSec: vi.fn().mockResolvedValue(0),
    app: {
      getRendererLiveness: vi.fn().mockResolvedValue({
        mainUptimeSec: 0,
        lastRendererHeartbeatAgeMs: null,
        rendererUnresponsiveSeen: false,
        rss: 0,
        heapUsed: 0,
      }),
      focusWindow: vi.fn().mockResolvedValue(undefined),
      requestAttention: vi.fn().mockResolvedValue(undefined),
      captureRendererHeapSnapshot: vi
        .fn()
        .mockResolvedValue({ ok: false, reason: 'unavailable' as const }),
      revealRendererHeapSnapshot: vi.fn().mockResolvedValue(false),
    },
    appData: {
      cleanupSummary: vi.fn().mockResolvedValue({ categories: [] }),
      cleanup: vi.fn().mockResolvedValue({ categories: [], totalBytesFreed: 0 }),
    },
    onSpellcheckReplace: vi.fn().mockReturnValue(() => {}),
    meshcore: {
      tcp: {
        connect: vi.fn().mockResolvedValue(undefined),
        write: vi.fn().mockResolvedValue(undefined),
        disconnect: vi.fn().mockResolvedValue(undefined),
        onData: vi.fn().mockReturnValue(() => {}),
        onDisconnected: vi.fn().mockReturnValue(() => {}),
      },
      ws: {
        connect: vi.fn().mockResolvedValue(undefined),
        write: vi.fn().mockResolvedValue(undefined),
        disconnect: vi.fn().mockResolvedValue(undefined),
        onData: vi.fn().mockReturnValue(() => {}),
        onDisconnected: vi.fn().mockReturnValue(() => {}),
      },
      openJsonFile: vi.fn().mockResolvedValue(null),
    },
    meshcom: {
      openContactsImportFile: vi.fn().mockResolvedValue(null),
      udp: {
        connect: vi.fn().mockResolvedValue(undefined),
        write: vi.fn().mockResolvedValue(undefined),
        disconnect: vi.fn().mockResolvedValue(undefined),
        getLinkMeter: vi.fn().mockResolvedValue({ rttMs: null }),
        onData: vi.fn().mockReturnValue(() => {}),
        onDisconnected: vi.fn().mockReturnValue(() => {}),
      },
      tcp: {
        connect: vi.fn().mockResolvedValue(undefined),
        write: vi.fn().mockResolvedValue(undefined),
        disconnect: vi.fn().mockResolvedValue(undefined),
        onData: vi.fn().mockReturnValue(() => {}),
        onDisconnected: vi.fn().mockReturnValue(() => {}),
      },
    },
    http: {
      preflight: vi.fn().mockResolvedValue(undefined),
      connect: vi.fn().mockResolvedValue(undefined),
      write: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn().mockResolvedValue(undefined),
      onData: vi.fn().mockReturnValue(() => {}),
    },
    hostLink: {
      probeHttpRtt: vi.fn().mockResolvedValue(null),
      probeTcpRtt: vi.fn().mockResolvedValue(null),
      getSessionMeter: vi.fn().mockResolvedValue(null),
    },
    meshtastic: {
      tcp: {
        connect: vi.fn().mockResolvedValue(undefined),
        write: vi.fn().mockResolvedValue(undefined),
        disconnect: vi.fn().mockResolvedValue(undefined),
        onData: vi.fn().mockReturnValue(() => {}),
        onDisconnected: vi.fn().mockReturnValue(() => {}),
      },
    },
    chat: {
      export: vi.fn().mockResolvedValue({ success: false }),
      exportHistory: vi.fn().mockResolvedValue({ success: false }),
      saveReticulumAttachment: vi.fn().mockResolvedValue({ success: false }),
      showItemInFolder: vi.fn().mockResolvedValue({ ok: true }),
      readReticulumAttachmentAsDataUrl: vi.fn().mockResolvedValue({ dataUrl: null }),
      readReticulumAttachmentBytes: vi.fn().mockResolvedValue({ dataBase64: null }),
      linkPreview: {
        fetch: vi.fn().mockResolvedValue(null),
      },
      outbox: {
        list: vi
          .fn()
          .mockImplementation((protocol: string) =>
            Promise.resolve(outboxMockRows.filter((r) => r.protocol === protocol)),
          ),
        add: vi.fn().mockImplementation((entry: OutboxEntryInput) => {
          const row = makeOutboxMockRow(entry);
          outboxMockRows.push(row);
          return Promise.resolve(row);
        }),
        updateStatus: vi
          .fn()
          .mockImplementation(
            (
              id: number,
              status: OutboxEntry['status'],
              error?: string,
              nextRetryAt?: number | null,
              attemptCount?: number,
            ) => {
              const row = outboxMockRows.find((r) => r.id === id);
              if (row) {
                row.status = status;
                if (error !== undefined) row.error = error ?? null;
                if (nextRetryAt !== undefined) row.nextRetryAt = nextRetryAt ?? null;
                if (attemptCount !== undefined) row.attemptCount = attemptCount;
                row.updatedAt = Date.now();
              }
              return Promise.resolve(undefined);
            },
          ),
        remove: vi.fn().mockImplementation((id: number) => {
          const idx = outboxMockRows.findIndex((r) => r.id === id);
          if (idx >= 0) outboxMockRows.splice(idx, 1);
          return Promise.resolve(undefined);
        }),
      },
    },
    meshtasticXmodem: {
      pickUploadFile: vi.fn().mockResolvedValue(null),
      saveDownloadFile: vi.fn().mockResolvedValue({ success: false }),
    },
    flasher: {
      saveFirmwareBackup: vi.fn().mockResolvedValue({ saved: false }),
    },
    support: {
      exportBundle: vi.fn().mockResolvedValue(null),
    },
    log: {
      getPath: vi.fn().mockResolvedValue('/tmp/test.log'),
      getRecentLines: vi.fn().mockResolvedValue([]),
      clear: vi.fn().mockResolvedValue(undefined),
      export: vi.fn().mockResolvedValue(null),
      onLine: vi.fn().mockReturnValue(() => {}),
      isVerboseEnabled: vi.fn().mockResolvedValue(false),
      startConnectionDebugCapture: vi.fn().mockResolvedValue({
        active: false,
        startedAtMs: null,
        untilMs: null,
        linesCaptured: 0,
      }),
      getConnectionDebugCaptureStatus: vi.fn().mockResolvedValue({
        active: false,
        startedAtMs: null,
        untilMs: null,
        linesCaptured: 0,
      }),
      setLineInterest: vi.fn().mockResolvedValue(0),
      onVerboseChanged: vi.fn().mockReturnValue(() => {}),
      logDeviceConnection: vi.fn().mockResolvedValue(undefined),
    },
    tak: {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      getStatus: vi.fn().mockResolvedValue({ running: false, port: 8089, clientCount: 0 }),
      getSettings: vi.fn().mockResolvedValue(null),
      getConnectedClients: vi.fn().mockResolvedValue([]),
      generateDataPackage: vi.fn().mockResolvedValue(undefined),
      regenerateCertificates: vi.fn().mockResolvedValue(undefined),
      pushNodeUpdates: vi.fn().mockResolvedValue(undefined),
      onStatus: vi.fn().mockReturnValue(() => {}),
      onClientConnected: vi.fn().mockReturnValue(() => {}),
      onClientDisconnected: vi.fn().mockReturnValue(() => {}),
      onClientUpdated: vi.fn().mockReturnValue(() => {}),
      getContacts: vi.fn().mockResolvedValue([]),
      onContacts: vi.fn().mockReturnValue(() => {}),
      remoteStart: vi.fn().mockResolvedValue(undefined),
      remoteStop: vi.fn().mockResolvedValue(undefined),
      remoteGetStatus: vi.fn().mockResolvedValue({ state: 'disconnected', host: '', port: 8089 }),
      remoteGetSettings: vi.fn().mockResolvedValue(null),
      remoteGetCredentials: vi.fn().mockResolvedValue({ caSubjects: [] }),
      remoteImportCredentials: vi.fn().mockResolvedValue(null),
      remoteEnroll: vi.fn().mockResolvedValue({ caSubjects: [] }),
      remoteClearCredentials: vi.fn().mockResolvedValue({ caSubjects: [] }),
      onRemoteStatus: vi.fn().mockReturnValue(() => {}),
      getStyleSettings: vi.fn().mockResolvedValue({ filters: [], sendUnmatched: true }),
      setStyleSettings: vi.fn().mockImplementation((s: unknown) => Promise.resolve(s)),
      pushChatMessage: vi.fn().mockResolvedValue(undefined),
      setChatChannels: vi.fn().mockResolvedValue(undefined),
      retireChatRooms: vi.fn().mockResolvedValue(undefined),
      pushDirectMessage: vi.fn().mockResolvedValue(undefined),
      setDirectMessaging: vi.fn().mockResolvedValue(undefined),
      dmStatus: vi.fn().mockResolvedValue(undefined),
      setDirectPeers: vi.fn().mockResolvedValue(undefined),
      setIncidentMarkers: vi.fn().mockResolvedValue(undefined),
      onInboundChat: vi.fn().mockReturnValue(() => {}),
    },
    bleCoexistence: {
      register: vi.fn().mockResolvedValue({
        connections: [],
        scanOwner: null,
        nobleYieldDecisionPending: false,
      }),
      unregister: vi.fn().mockResolvedValue({
        connections: [],
        scanOwner: null,
        nobleYieldDecisionPending: false,
      }),
      assertCanConnect: vi.fn().mockResolvedValue({
        connections: [],
        scanOwner: null,
        nobleYieldDecisionPending: false,
      }),
      getState: vi.fn().mockResolvedValue({
        connections: [],
        scanOwner: null,
        nobleYieldDecisionPending: false,
      }),
      acquireScan: vi.fn().mockResolvedValue({
        ok: true,
        connections: [],
        scanOwner: 'reticulum',
        nobleYieldDecisionPending: false,
      }),
      releaseScan: vi.fn().mockResolvedValue({
        connections: [],
        scanOwner: null,
        nobleYieldDecisionPending: false,
      }),
      suspendForReticulumBleConnect: vi.fn().mockResolvedValue({
        connections: [],
        scanOwner: null,
        nobleYieldDecisionPending: false,
      }),
    },
    quantlinks: {
      status: vi.fn().mockResolvedValue({ configured: false }),
      chooseNodeStateDir: vi.fn().mockResolvedValue({ selected: false }),
      pairingBegin: vi.fn().mockResolvedValue({
        id: '0'.repeat(48),
        label: 'mesh-client',
        sas: '123456',
        expiresAt: 0,
      }),
      remotePairingBegin: vi.fn().mockResolvedValue({
        id: '0'.repeat(48),
        label: 'mesh-client',
        sas: '123456',
        expiresAt: 0,
      }),
      pairingPoll: vi.fn().mockResolvedValue({ approved: false }),
      listResources: vi.fn().mockResolvedValue({ resources: [] }),
      applyChange: vi.fn().mockResolvedValue({ outcome: null }),
      listObjects: vi.fn().mockResolvedValue({ objects: [] }),
      downloadSave: vi.fn().mockResolvedValue({ saved: false }),
    },
    reticulum: {
      start: vi.fn().mockResolvedValue({ running: true, port: 19437, pid: 1 }),
      stop: vi.fn().mockResolvedValue(undefined),
      getStatus: vi.fn().mockResolvedValue({ running: false, port: 0, pid: null }),
      syncInterfaceIssueScope: vi.fn().mockResolvedValue({ running: false, port: 0, pid: null }),
      clearInterfaceIssuesForOnlineInterfaces: vi
        .fn()
        .mockResolvedValue({ running: false, port: 0, pid: null }),
      proxyGet: vi.fn().mockResolvedValue({ status: 'ok' }),
      proxyPost: vi.fn().mockResolvedValue({ ok: true }),
      proxyPut: vi.fn().mockResolvedValue({ ok: true }),
      proxyDelete: vi.fn().mockResolvedValue({ ok: true }),
      factoryReset: vi.fn().mockResolvedValue({ ok: true }),
      readDefaultConfigFile: vi.fn().mockResolvedValue({ path: null, content: null }),
      detectSystemInstance: vi.fn().mockResolvedValue({
        configPath: null,
        shareInstance: true,
        sharedInstanceType: 'tcp',
        endpoint: '127.0.0.1:37428',
        running: false,
        serialPorts: [],
      }),
      showConfigImportDialog: vi.fn().mockResolvedValue({ path: null, content: null }),
      showIdentityImportDialog: vi
        .fn()
        .mockResolvedValue({ path: null, contentBase64: null, byteLength: null, error: null }),
      showIdentityBackupImportDialog: vi
        .fn()
        .mockResolvedValue({ path: null, contentText: null, error: null }),
      saveIdentityExportDialog: vi.fn().mockResolvedValue({ path: null, error: null }),
      saveBlocklistDialog: vi.fn().mockResolvedValue({ path: null, error: null }),
      openBlocklistDialog: vi.fn().mockResolvedValue({ hashes: null, skipped: 0, error: null }),
      showNomadContentSourceDialog: vi.fn().mockResolvedValue({ canceled: true, path: null }),
      setNomadContentSource: vi.fn().mockResolvedValue({ ok: true }),
      validateConfig: vi.fn().mockResolvedValue({ ok: true, issues: [] }),
      onEvent: vi.fn().mockReturnValue(() => {}),
      onVoiceAudio: vi.fn().mockReturnValue(() => {}),
      onStatus: vi.fn().mockReturnValue(() => {}),
      rrcHub: {
        getStatus: vi.fn().mockResolvedValue({ ok: true }),
        updateConfig: vi.fn().mockResolvedValue({ ok: true }),
        setEnabled: vi.fn().mockResolvedValue({ ok: true }),
        announceNow: vi.fn().mockResolvedValue({ ok: true }),
        regenerateIdentity: vi.fn().mockResolvedValue({ ok: true }),
        listRooms: vi.fn().mockResolvedValue({ ok: true, rooms: [] }),
        upsertRoom: vi.fn().mockResolvedValue({ ok: true, rooms: [] }),
        deleteRoom: vi.fn().mockResolvedValue({ ok: true, rooms: [] }),
        listPeople: vi.fn().mockResolvedValue({ ok: true, people: [] }),
        listBans: vi.fn().mockResolvedValue({ ok: true, bans: [] }),
        listAudit: vi.fn().mockResolvedValue({ ok: true, entries: [] }),
        clearAudit: vi.fn().mockResolvedValue({ ok: true, entries: [] }),
        moderate: vi.fn().mockResolvedValue({ ok: true, bans: [] }),
      },
      rrc: {
        listHubs: vi.fn().mockResolvedValue({ hubs: [] }),
        upsertHub: vi.fn().mockResolvedValue({ ok: true }),
        setFavorite: vi.fn().mockResolvedValue({ ok: true }),
        connect: vi.fn().mockResolvedValue({ ok: true }),
        disconnect: vi.fn().mockResolvedValue({ ok: true }),
        getStatus: vi.fn().mockResolvedValue({
          sessions: [],
          identity_hash: null,
        }),
        join: vi.fn().mockResolvedValue({ ok: true }),
        part: vi.fn().mockResolvedValue({ ok: true }),
        send: vi.fn().mockResolvedValue({ ok: true }),
        setNickname: vi.fn().mockResolvedValue({ ok: true }),
        getRooms: vi.fn().mockResolvedValue({ rooms: [] }),
      },
      rnsh: {
        connect: vi.fn().mockResolvedValue({ ok: true }),
        input: vi.fn().mockResolvedValue({ ok: true }),
        resize: vi.fn().mockResolvedValue({ ok: true }),
        disconnect: vi.fn().mockResolvedValue({ ok: true }),
        getStatus: vi.fn().mockResolvedValue({ sessions: [] }),
      },
      voice: {
        getStatus: vi.fn().mockResolvedValue({
          available: true,
          enabled: true,
          running: true,
          microphone_muted: false,
          codec: 'opus',
          active_call: null,
        }),
        call: vi.fn().mockResolvedValue({ ok: true }),
        answer: vi.fn().mockResolvedValue({ ok: true }),
        reject: vi.fn().mockResolvedValue({ ok: true }),
        hangup: vi.fn().mockResolvedValue({ ok: true }),
        mute: vi.fn().mockResolvedValue({ ok: true, microphone_muted: false }),
        sendAudio: vi.fn().mockResolvedValue({ ok: true }),
      },
      voiceMemo: {
        start: vi.fn().mockResolvedValue({ ok: true, session_id: 'test-memo-session' }),
        sendAudio: vi.fn().mockResolvedValue({ ok: true }),
        stop: vi.fn().mockResolvedValue({
          ok: true,
          ogg_base64: '',
          duration_ms: 0,
          size_bytes: 0,
          mode: 16,
        }),
        cancel: vi.fn().mockResolvedValue({ ok: true }),
      },
      rncp: {
        send: vi.fn().mockResolvedValue({ ok: true }),
        fetch: vi.fn().mockResolvedValue({ ok: true }),
        cancel: vi.fn().mockResolvedValue({ ok: true }),
        accept: vi.fn().mockResolvedValue({ ok: true }),
        reject: vi.fn().mockResolvedValue({ ok: true }),
        getStatus: vi.fn().mockResolvedValue({ transfers: [], pending_offers: [] }),
        getListener: vi
          .fn()
          .mockResolvedValue({ enabled: false, inbound_mode: 'off', allowed: [], blocked: [] }),
        setListener: vi.fn().mockResolvedValue({ ok: true }),
        announce: vi.fn().mockResolvedValue({ ok: true }),
        showOpenFileDialog: vi.fn().mockResolvedValue({ canceled: true, path: null }),
        showSaveDirectoryDialog: vi.fn().mockResolvedValue({ canceled: true, path: null }),
        revealInFolder: vi.fn().mockResolvedValue({ ok: true }),
      },
      rngit: {
        chooseCloneParent: vi.fn().mockResolvedValue({ canceled: true, path: null }),
        clone: vi.fn().mockResolvedValue({ ok: true }),
        startJob: vi.fn().mockResolvedValue({ ok: true }),
        chooseDownloadDir: vi.fn().mockResolvedValue({ canceled: true, path: null }),
        downloadRelease: vi.fn().mockResolvedValue({ ok: true }),
        chooseHostContentSource: vi.fn().mockResolvedValue({ canceled: true, path: null }),
        setHostContentSource: vi.fn().mockResolvedValue({ ok: true }),
        revealPath: vi.fn().mockResolvedValue({ ok: true }),
      },
      remote: {
        pathCapability: vi.fn().mockResolvedValue({
          destination_hash: '',
          speed: 'unknown',
          via_atoms: [],
          transfer_allowed: false,
          shell_allowed: true,
        }),
        getIdentity: vi.fn().mockResolvedValue({ identity_hash: null, rncp_receive_hash: null }),
      },
      games: {
        getStatus: vi.fn().mockResolvedValue({ available: true, enabled: true, running: true }),
        listApps: vi.fn().mockResolvedValue({ apps: [] }),
        listSessions: vi.fn().mockResolvedValue({ sessions: [] }),
        getSession: vi.fn().mockResolvedValue({ session: null }),
        sendAction: vi.fn().mockResolvedValue({ ok: true }),
        resend: vi.fn().mockResolvedValue({ ok: true }),
        markRead: vi.fn().mockResolvedValue({ ok: true }),
        deleteSession: vi.fn().mockResolvedValue({ ok: true }),
      },
    },
    vault: {
      setPasscode: vi.fn().mockResolvedValue({ ok: true }),
      unlock: vi.fn().mockResolvedValue({ ok: true }),
      lock: vi.fn().mockResolvedValue({ ok: true }),
      status: vi.fn().mockResolvedValue({ configured: false, unlocked: false }),
    },
    deepLink: {
      onOpenUrl: vi.fn().mockReturnValue(() => {}),
    },
    geo: {
      resolvePlace: vi.fn().mockResolvedValue(null),
      locatePoint: vi.fn().mockResolvedValue(null),
      boundaryPacks: {
        list: vi.fn().mockResolvedValue([]),
        pick: vi.fn().mockResolvedValue({ ok: false, code: 'cancelled' }),
        import: vi.fn().mockResolvedValue({}),
        remove: vi.fn().mockResolvedValue({ ok: true }),
      },
    },
    weather: {
      pointForecast: vi.fn().mockResolvedValue({
        ok: false,
        error: { code: 'offline', message: 'offline' },
      }),
      grid: vi.fn().mockResolvedValue({
        ok: false,
        error: { code: 'offline', message: 'offline' },
      }),
      radarFrames: vi.fn().mockResolvedValue({
        ok: false,
        error: { code: 'offline', message: 'offline' },
      }),
      clearMemoryCache: vi.fn().mockResolvedValue({ ok: true }),
    },
    elevation: {
      sampleProfile: vi.fn().mockResolvedValue({
        ok: false,
        error: { code: 'offline', message: 'offline' },
      }),
      estimateHgt: vi.fn().mockResolvedValue({
        ok: true,
        data: { tileNames: [], missingTileNames: [], missingBytes: 0 },
      }),
      downloadHgt: vi.fn().mockResolvedValue({ ok: true, data: { completed: 0, failed: 0 } }),
      cancelHgtDownload: vi.fn().mockResolvedValue({ ok: true }),
      cacheStats: vi.fn().mockResolvedValue({ sampleEntries: 0, hgtTiles: 0, hgtBytes: 0 }),
      clearCache: vi.fn().mockResolvedValue({ ok: true }),
      onHgtProgress: vi.fn().mockReturnValue(() => {}),
    },
    gps: {
      exportGpx: vi.fn().mockResolvedValue({ success: false, reason: 'cancelled' }),
    },
    mecp: {
      appendReceived: vi.fn().mockResolvedValue({ ok: true }),
      exportReceivedLog: vi.fn().mockResolvedValue({ success: false }),
    },
    meshProfiles: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({
        id: 'profile-1',
        name: 'Home',
        createdAt: 0,
      }),
      rename: vi.fn().mockImplementation((id: string, name: string) =>
        Promise.resolve({
          id,
          name,
          createdAt: 0,
        }),
      ),
      archive: vi.fn().mockResolvedValue(undefined),
      setActive: vi.fn().mockResolvedValue(undefined),
    },
    deviceBackup: {
      exportDialog: vi.fn().mockResolvedValue({ cancelled: true }),
      importDialog: vi.fn().mockResolvedValue({ cancelled: true, content: undefined }),
    },
    localApi: {
      getStatus: vi.fn().mockResolvedValue({
        enabled: false,
        authEnabled: false,
        credentialsConfigured: false,
        listening: false,
        host: '127.0.0.1',
        port: 18765,
        userId: null,
      }),
      setEnabled: vi.fn().mockResolvedValue({
        enabled: false,
        authEnabled: false,
        credentialsConfigured: false,
        listening: false,
        host: '127.0.0.1',
        port: 18765,
        userId: null,
      }),
      setAuthEnabled: vi.fn().mockResolvedValue({
        enabled: false,
        authEnabled: false,
        credentialsConfigured: false,
        listening: false,
        host: '127.0.0.1',
        port: 18765,
        userId: null,
      }),
      setCredentials: vi.fn().mockResolvedValue({
        enabled: false,
        authEnabled: true,
        credentialsConfigured: true,
        listening: false,
        host: '127.0.0.1',
        port: 18765,
        userId: 'user',
      }),
      forgetCredentials: vi.fn().mockResolvedValue({
        enabled: false,
        authEnabled: false,
        credentialsConfigured: false,
        listening: false,
        host: '127.0.0.1',
        port: 18765,
        userId: null,
      }),
      getListenInfo: vi.fn().mockResolvedValue({
        host: '127.0.0.1',
        port: 18765,
        enabled: false,
        authEnabled: false,
        credentialsConfigured: false,
        userId: null,
      }),
      onStatus: vi.fn(() => () => {}),
      onSendRequest: vi.fn(() => () => {}),
      respondSend: vi.fn(),
      publishEvents: vi.fn(),
      reportFocus: vi.fn(),
      reportIdentities: vi.fn(),
    },
    wardrive: {
      start: vi.fn().mockResolvedValue({
        id: 'wd-1',
        identityId: '',
        label: 'Session',
        startedAt: 0,
        endedAt: null,
        packetCount: 0,
        nodeCount: 0,
        rfCount: 0,
        mqttCount: 0,
      }),
      stop: vi.fn().mockResolvedValue(null),
      list: vi.fn().mockResolvedValue([]),
      getActive: vi.fn().mockResolvedValue(null),
      getTrack: vi.fn().mockResolvedValue({ points: [] }),
      recordPoint: vi.fn().mockResolvedValue({ ok: true }),
      recordPacket: vi.fn().mockResolvedValue({ ok: true }),
      export: vi.fn().mockResolvedValue({ cancelled: true }),
      clearAll: vi.fn().mockResolvedValue({ ok: true }),
    },
  } satisfies ElectronAPI;
}
