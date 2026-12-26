// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  interpolationPlaceholderIssues,
  localeStringQualityIssues,
  localeValueParityIssues,
  nodeListPanelConnectionCrossKeyIssues,
  placeholderNameSet,
  protectedBrandIssues,
  meshcoreCliPresetHasWireToken,
  protectedProtocolTokenIssues,
  RETICULUM_RUNTIME_PREFIX,
  roomsSavedPasswordsCrossKeyIssues,
  roomsSidebarMarkerCrossKeyIssues,
  scheduledBroadcastStatusCrossKeyIssues,
} from './check-i18n-quality.mjs';

function expectIssue(issues, substring) {
  expect(issues.some((msg) => msg.includes(substring))).toBe(true);
}

describe('localeStringQualityIssues', () => {
  const enCopyFailed = 'Copy failed';
  const enCopyMeshtastic = 'Copy meshtastic:// link';
  const enCopyPublicKey = 'Copy';
  const enPreviewLora = 'LoRa: region {{region}}, preset {{preset}}, usePreset {{usePreset}}';
  const enRoleSecondary = 'Secondary';
  const enModeAdd = 'Add channels';
  const enRemoteBanner = 'Configuring remote node: {{name}} ({{nodeId}})';
  const enRequiresLocalRadio = 'Connect a local Meshtastic radio to use remote administration.';
  const enRemoteAdminSetupHint =
    'Copy this key and add it as an Admin Key on remote nodes you want to configure. See Meshtastic remote admin docs.';
  const enOfflineGate =
    'Wait a few minutes after reconnecting before auto-fetch runs; use Catch up manually.';

  it('flags untranslated Catch up in offline_gate', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'chatPanel.fetchStoreForwardHistoryError.offline_gate',
      val: 'Espere unos minutos; use Catch up manualmente.',
      enVal: enOfflineGate,
    });
    expectIssue(
      issues,
      'translate "Catch up" using the locale fetchStoreForwardHistory button label',
    );
  });

  it('passes offline_gate when Catch up is localized', () => {
    expect(
      localeStringQualityIssues({
        locale: 'es',
        flatKey: 'chatPanel.fetchStoreForwardHistoryError.offline_gate',
        val: 'Espere unos minutos; utilice Póngase al día manualmente.',
        enVal: enOfflineGate,
      }),
    ).toEqual([]);
  });

  it('flags CAT __ PH __ placeholders in remoteBanner', () => {
    const issues = localeStringQualityIssues({
      locale: 'ja',
      flatKey: 'configureNode.remoteBanner',
      val: 'リモートノードの設定： __ PH0 __ (__ PH1 __)',
      enVal: enRemoteBanner,
    });
    expectIssue(issues, 'CAT/XLIFF __ PH __ placeholder residue is not allowed');
  });

  it('flags compacted CAT _PHP / __PHP / __PH residue', () => {
    for (const val of [
      '_PHP0__ leftover',
      '__PHP__ leftover',
      '__PH__ leftover',
      '__PHP leftover',
    ]) {
      const issues = localeStringQualityIssues({
        locale: 'ja',
        flatKey: 'radioPanel.advertFloodScopeCleared',
        val,
        enVal: 'Flood advert scope cleared (unscoped)',
      });
      expectIssue(issues, 'CAT/XLIFF __ PH __ placeholder residue is not allowed');
    }
  });

  it('does not treat {{sensor_ph}} interpolation names as CAT residue', () => {
    const issues = localeStringQualityIssues({
      locale: 'ja',
      flatKey: 'radioPanel.advertFloodScopeCleared',
      val: 'Flood advert {{sensor_ph}} スコープをクリアしました（未スコープ）',
      enVal: 'Flood advert {{sensor_ph}} scope cleared (unscoped)',
    });
    expect(issues.some((msg) => msg.includes('CAT/XLIFF __ PH __ placeholder residue'))).toBe(
      false,
    );
  });

  it('keeps CAT residue visible when an interpolation sits next to it', () => {
    const issues = localeStringQualityIssues({
      locale: 'ja',
      flatKey: 'radioPanel.advertFloodScopeCleared',
      val: '__PHP{{name}}suffix',
      enVal: 'Flood advert {{name}} scope cleared (unscoped)',
    });
    expectIssue(issues, 'CAT/XLIFF __ PH __ placeholder residue is not allowed');
  });

  it('flags Cyrillic Meshtastic transliteration without brand token', () => {
    const issues = localeStringQualityIssues({
      locale: 'ru',
      flatKey: 'configureNode.requiresLocalRadio',
      val: 'Подключите местное мештастическое радио, чтобы использовать удаленное администрирование.',
      enVal: enRequiresLocalRadio,
    });
    expectIssue(issues, 'use brand name "Meshtastic", not Cyrillic transliteration');
  });

  it('flags untranslated remote admin docs phrase', () => {
    const issues = localeStringQualityIssues({
      locale: 'cs',
      flatKey: 'securityPanel.remoteAdminSetupHint',
      val: 'Zkopírujte tento klíč. Viz Meshtastic remote admin docs.',
      enVal: enRemoteAdminSetupHint,
    });
    expectIssue(issues, 'translate "remote admin docs"');
  });

  it('flags copyPublicKey identical to English', () => {
    const issues = localeStringQualityIssues({
      locale: 'pt-BR',
      flatKey: 'securityPanel.copyPublicKey',
      val: enCopyPublicKey,
      enVal: enCopyPublicKey,
    });
    expectIssue(issues, 'copyPublicKey" is still identical to English');
  });

  it('flags UTF-8 mojibake', () => {
    const issues = localeStringQualityIssues({
      locale: 'uk',
      flatKey: 'radioPanel.channelUrl.copyFailed',
      val: 'ÐÐµ Ð²Ð´Ð°Ð»Ð¾ÑÑÑ ÑÐºÐ¾Ð¿ÑÑÐ²Ð°ÑÐ¸',
      enVal: enCopyFailed,
    });
    expectIssue(issues, 'mojibake/encoding corruption detected');
  });

  it('flags whitespace inside meshtastic://', () => {
    const issues = localeStringQualityIssues({
      locale: 'id',
      flatKey: 'radioPanel.channelUrl.meshtasticUrlLabel',
      val: 'meshtastic :// link',
      enVal: 'meshtastic:// link',
    });
    expectIssue(issues, 'meshtastic:// scheme must not contain whitespace before "://"');
  });

  it('flags whitespace inside lxm:// before ://', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'qrIngest.hint',
      val: 'Paste lxm :// blob here',
      enVal: 'Paste lxm:// blob here',
    });
    expectIssue(issues, 'lxm:// / lxma:// scheme must not contain whitespace before "://"');
  });

  it('accepts alphabetic paper payload prefixes on lxm:// URIs', () => {
    // Alphabetic base64url-style prefix (not a secret — repeated alphabet for lint).
    const paperBlob = `${'Abcdefghij'.repeat(5)}${'0123456789'.repeat(2)}`;
    const issues = localeStringQualityIssues({
      locale: 'en',
      flatKey: 'chatPanel.shareAsPaperHint',
      val: `Show QR for lxm://${paperBlob} offline`,
      enVal: `Show QR for lxm://${paperBlob} offline`,
    });
    expect(issues).not.toEqual(
      expect.arrayContaining([expect.stringContaining('glued to a word')]),
    );
  });

  it('flags meshtastisch misspelling', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'radioPanel.channelUrl.pasteUrlPlaceholder',
      val: 'https://meshtastic.org/e/#… oder meshtastisch://…',
      enVal: 'https://meshtastic.org/e/#… or meshtastic://…',
    });
    expectIssue(issues, 'use protocol spelling "meshtastic", not "meshtastisch"');
  });

  it('flags Chinese CAT garbage placeholders', () => {
    const issues = localeStringQualityIssues({
      locale: 'zh',
      flatKey: 'radioPanel.channelUrl.copyFailed',
      val: '复制% 1 个文件夹( C)',
      enVal: enCopyFailed,
    });
    expectIssue(issues, 'Chinese CAT/Qt placeholder garbage');
  });

  it('flags French chaînes false friend in channel URL copy', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'radioPanel.channelUrl.addWarning',
      val: 'Les chaînes existantes sont ignorées.',
      enVal: 'Existing channels with the same name are skipped.',
    });
    expectIssue(issues, 'French "chaîne(s)" means broadcast channel');
  });

  it('flags untranslated copyMeshtastic identical to English', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'radioPanel.channelUrl.copyMeshtastic',
      val: enCopyMeshtastic,
      enVal: enCopyMeshtastic,
    });
    expectIssue(issues, 'still identical to English');
  });

  it('flags English Copy meshtastic prefix in non-English locale', () => {
    const issues = localeStringQualityIssues({
      locale: 'tr',
      flatKey: 'radioPanel.channelUrl.copyMeshtastic',
      val: 'Copy meshtastic :// link',
      enVal: enCopyMeshtastic,
    });
    expectIssue(issues, 'still starts with English "Copy meshtastic"');
  });

  it('flags truncated roleSecondary (single Latin letter)', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'radioPanel.channelUrl.roleSecondary',
      val: 'B',
      enVal: enRoleSecondary,
    });
    expectIssue(issues, 'roleSecondary looks truncated');
  });

  it('allows short CJK roleSecondary labels', () => {
    expect(
      localeStringQualityIssues({
        locale: 'zh',
        flatKey: 'radioPanel.channelUrl.roleSecondary',
        val: '二级',
        enVal: enRoleSecondary,
      }),
    ).toEqual([]);
  });

  it('flags ALL CAPS modeAdd in Latin locales', () => {
    const issues = localeStringQualityIssues({
      locale: 'pl',
      flatKey: 'radioPanel.channelUrl.modeAdd',
      val: 'DODAJ KANAŁY',
      enVal: enModeAdd,
    });
    expectIssue(issues, 'modeAdd must not be ALL CAPS');
  });

  it('flags missing {{usePreset}} in previewLora', () => {
    const issues = localeStringQualityIssues({
      locale: 'pl',
      flatKey: 'radioPanel.channelUrl.previewLora',
      val: 'LoRa: region {{region}}, preset {{preset}}, użyj Reset {{preset}}',
      enVal: enPreviewLora,
    });
    expectIssue(issues, 'missing {{usePreset}} interpolation');
  });

  it('passes valid Ukrainian copyFailed', () => {
    expect(
      localeStringQualityIssues({
        locale: 'uk',
        flatKey: 'radioPanel.channelUrl.copyFailed',
        val: 'Не вдалося скопіювати',
        enVal: enCopyFailed,
      }),
    ).toEqual([]);
  });

  it('passes valid meshtastic:// label', () => {
    expect(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'radioPanel.channelUrl.copyMeshtastic',
        val: 'meshtastic://-Link kopieren',
        enVal: enCopyMeshtastic,
      }),
    ).toEqual([]);
  });

  it('flags untranslated channelLoading identical to English', () => {
    const issues = localeStringQualityIssues({
      locale: 'cs',
      flatKey: 'radioPanel.channelLoading',
      val: 'Loading…',
      enVal: 'Loading…',
    });
    expectIssue(issues, 'channelLoading" is still identical to English');
  });

  it('flags ASCII ellipsis when English uses Unicode …', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'radioPanel.channelLoading',
      val: 'Chargement....',
      enVal: 'Loading…',
    });
    expectIssue(issues, 'use Unicode ellipsis (…) instead of ASCII dots');
  });

  it('flags ASCII ellipsis on connectionPanel.autoConnectingTo', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'connectionPanel.autoConnectingTo',
      val: 'Automatische Verbindung mit {{deviceName}}...',
      enVal: 'Auto-connecting to {{deviceName}}…',
    });
    expectIssue(issues, 'use Unicode ellipsis (…) instead of ASCII dots');
  });

  it('flags double Unicode ellipsis on stageAutoConnectingBle copy', () => {
    const issues = localeStringQualityIssues({
      locale: 'zh',
      flatKey: 'connectionPanel.stageAutoConnectingBle',
      val: '正在自动连接到 {{deviceName}}……',
      enVal: 'Auto-connecting to {{deviceName}}…',
    });
    expectIssue(issues, 'use a single Unicode ellipsis (…), not repeated');
  });

  it('flags autoReconnectInProgress connect-vs-reconnect false friend in Ukrainian', () => {
    const issues = localeStringQualityIssues({
      locale: 'uk',
      flatKey: 'connectionPanel.autoReconnectInProgress',
      val: 'Триває автоматичне підключення…',
      enVal: 'Auto-reconnect in progress…',
    });
    expectIssue(issues, 'autoReconnectInProgress false friend');
  });

  it('passes valid autoReconnectInProgress in Ukrainian', () => {
    expect(
      localeStringQualityIssues({
        locale: 'uk',
        flatKey: 'connectionPanel.autoReconnectInProgress',
        val: 'Триває автоматичне повторне підключення…',
        enVal: 'Auto-reconnect in progress…',
      }),
    ).toEqual([]);
  });

  it('flags retryRemoteChannels loading-channel false friend in Spanish', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'radioPanel.retryRemoteChannels',
      val: 'Reintentar canales de carga',
      enVal: 'Retry loading channels',
    });
    expectIssue(issues, 'retryRemoteChannels false friend');
  });

  it('passes valid retryRemoteChannels in Spanish', () => {
    expect(
      localeStringQualityIssues({
        locale: 'es',
        flatKey: 'radioPanel.retryRemoteChannels',
        val: 'Reintentar cargar los canales',
        enVal: 'Retry loading channels',
      }),
    ).toEqual([]);
  });

  it('flags Dutch mislukte on channelLoadFailed', () => {
    const issues = localeStringQualityIssues({
      locale: 'nl',
      flatKey: 'radioPanel.channelLoadFailed',
      val: 'Laden mislukte',
      enVal: 'Load failed',
    });
    expectIssue(issues, 'use past participle "mislukt"');
  });

  it('flags CAT XLIFF XML tags in roomsPanel cliSend', () => {
    const issues = localeStringQualityIssues({
      locale: 'it',
      flatKey: 'roomsPanel.cliSend',
      val: '<g id="9770">Spedisci</g>:',
      enVal: 'Send',
    });
    expectIssue(issues, 'CAT/XLIFF/Memsource XML residue is not allowed');
  });

  it('flags __ PH0 __ placeholders in roomsPanel postCount', () => {
    const issues = localeStringQualityIssues({
      locale: 'ja',
      flatKey: 'roomsPanel.postCount',
      val: '__ PH0 __件の投稿',
      enVal: '{{count}} posts',
    });
    expectIssue(issues, 'CAT/XLIFF __ PH __ placeholder residue is not allowed');
  });

  it('flags hotel-room false friend in roomsPanel copy', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'roomsPanel.postPlaceholder',
      val: 'Im Zimmer posten…',
      enVal: 'Post to room…',
    });
    expectIssue(issues, 'roomsPanel false friend');
    expectIssue(issues, 'not hotel "Zimmer"');
  });

  it('flags hotel-room false friend on tabs.rooms', () => {
    const issues = localeStringQualityIssues({
      locale: 'pl',
      flatKey: 'tabs.rooms',
      val: 'Pomieszczenia',
      enVal: 'Rooms',
    });
    expectIssue(issues, 'roomsPanel false friend');
    expectIssue(issues, 'pomieszczenie');
  });

  it('flags untranslated English readOnlyBadge in roomsPanel', () => {
    const issues = localeStringQualityIssues({
      locale: 'tr',
      flatKey: 'roomsPanel.readOnlyBadge',
      val: ' (read only)',
      enVal: 'Read-only',
    });
    expectIssue(issues, 'translate readOnlyBadge');
  });

  it('flags MT sentence in guestPasswordPlaceholder', () => {
    const issues = localeStringQualityIssues({
      locale: 'ko',
      flatKey: 'roomsPanel.guestPasswordPlaceholder',
      val: '제 이름은 Azlan입니다.',
      enVal: 'hello',
    });
    expectIssue(issues, 'roomsPanel password placeholder looks like an MT sentence');
  });

  it('flags long garbage guestPasswordPlaceholder', () => {
    const issues = localeStringQualityIssues({
      locale: 'ja',
      flatKey: 'roomsPanel.guestPasswordPlaceholder',
      val: 'baka ja nai yo extra words here',
      enVal: 'hello',
    });
    expectIssue(issues, 'roomsPanel password placeholder must be a short literal');
  });

  it('passes valid roomsPanel admin password placeholders', () => {
    expect(
      localeStringQualityIssues({
        locale: 'fr',
        flatKey: 'roomsPanel.adminPasswordPlaceholder',
        val: 'mot de passe',
        enVal: 'password',
      }),
    ).toEqual([]);
  });

  it('passes valid MeshCore Room terminology in roomsPanel', () => {
    expect(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'roomsPanel.postPlaceholder',
        val: 'Im Raum posten…',
        enVal: 'Post to room…',
      }),
    ).toEqual([]);
  });

  it('flags hotel-room false friend on nodesPanel.meshcoreTypeRoom', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'nodesPanel.meshcoreTypeRoom',
      val: 'Habitación',
      enVal: 'Room',
    });
    expectIssue(issues, 'roomsPanel false friend');
    expectIssue(issues, 'habitación');
  });

  it('flags nl advertentie for mesh flood advert copy', () => {
    const issues = localeStringQualityIssues({
      locale: 'nl',
      flatKey: 'appPanel.floodAdvertHelp',
      val: 'Verzendt een overstromingsadvertentie wanneer verbonden.',
      enVal: 'Sends a flood advert when connected.',
    });
    expectIssue(issues, 'nl mesh-advert false friend');
  });

  it('flags de Oberfräse on device role router', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'radioPanel.deviceRoles.2.label',
      val: 'Oberfräse',
      enVal: 'Router',
    });
    expectIssue(issues, 'de device role false friend');
    expectIssue(issues, 'Oberfräse');
  });

  it('flags translated guestPasswordPlaceholder instead of literal hello', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'roomsPanel.guestPasswordPlaceholder',
      val: 'hola',
      enVal: 'hello',
    });
    expectIssue(issues, 'guestPasswordPlaceholder must stay literal wire password "hello"');
  });

  it('flags ja hotel 部屋 on roomsPanel.postPlaceholder', () => {
    const issues = localeStringQualityIssues({
      locale: 'ja',
      flatKey: 'roomsPanel.postPlaceholder',
      val: '部屋に投稿…',
      enVal: 'Post to room…',
    });
    expectIssue(issues, 'roomsPanel false friend');
    expectIssue(issues, 'ルーム');
  });

  it('flags legal false friend on mqttProxyToClientEnabled', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'modulePanel.fields.mqttProxyToClientEnabled',
      val: 'Prokura gegenüber dem Kunden',
      enVal: 'Proxy to client',
    });
    expectIssue(issues, 'mqttProxy false friend');
  });

  it('flags English Proxy to client in mqttProxyRequired', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'modulePanel.errors.mqttProxyRequired',
      val: 'Activez « Proxy to client » pour transférer MQTT.',
      enVal:
        'This radio has no Wi-Fi. Enable “Proxy to client” so the app forwards MQTT, or use LoRa “OK to MQTT” instead of device-side MQTT.',
    });
    expectIssue(issues, 'mqttProxyRequired still quotes English');
  });

  it('flags spaced Wi-Fi from auto-translate', () => {
    const issues = localeStringQualityIssues({
      locale: 'id',
      flatKey: 'modulePanel.errors.mqttProxyRequired',
      val: 'Radio ini tidak memiliki Wi - Fi.',
      enVal:
        'This radio has no Wi-Fi. Enable “Proxy to client” so the app forwards MQTT, or use LoRa “OK to MQTT” instead of device-side MQTT.',
    });
    expectIssue(issues, 'Wi-Fi" without spaces');
  });

  it('flags spaces inside chat mention syntax from auto-translate', () => {
    for (const val of [
      '@ [Your name] 님에 대한 알림.',
      '@[ Your name]の通知。',
      'RRC는 @ nickname을 사용',
    ]) {
      const issues = localeStringQualityIssues({
        locale: 'ko',
        flatKey: 'notificationPolicy.help',
        val,
        enVal: 'Mentions mode alerts for @[Your name]. RRC uses @nickname.',
      });
      expectIssue(issues, 'mention syntax');
    }
  });

  it('flags broken ATAK mention tokens even when English has prose @ and', () => {
    const enVal =
      "To reply to someone from ATAK, start with @ and the start of their name: @silver are you on? goes out as MeshCore's reply @[Silver Eagle] are you on?. @@ replies to whoever spoke last.";
    for (const val of [
      'mulai dengan @ dan nama: @ silver are you on? @[ Silver Eagle] @@',
      '开始 @ 和名字： @ silver @ [Silver Eagle] @ @',
      '@ silver @[ Silver Eagle] @ @',
      '@[ Elang Perak] are you on?',
      '@[  Nama] @@',
    ]) {
      const issues = localeStringQualityIssues({
        locale: 'id',
        flatKey: 'takServerPanel.channelRepliesHint',
        val,
        enVal,
      });
      expectIssue(issues, 'mention syntax');
    }
    const kept = localeStringQualityIssues({
      locale: 'id',
      flatKey: 'takServerPanel.channelRepliesHint',
      val: 'mulai dengan @ dan nama: @silver are you on? @[Silver Eagle] @@',
      enVal,
    });
    expect(kept.filter((issue) => issue.includes('mention syntax'))).toEqual([]);
    const translated = localeStringQualityIssues({
      locale: 'id',
      flatKey: 'takServerPanel.channelRepliesHint',
      val: 'mulai dengan @ dan nama: @silver are you on? @[Elang Perak] @@',
      enVal,
    });
    expect(translated.filter((issue) => issue.includes('mention syntax'))).toEqual([]);
  });

  it('accepts contiguous translated mention placeholders', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'notificationPolicy.help',
      val: 'Der Erwähnungsmodus benachrichtigt bei @[Ihr Name]. RRC verwendet @Nickname.',
      enVal: 'Mentions mode alerts for @[Your name]. RRC uses @nickname.',
    });
    expect(issues.filter((issue) => issue.includes('mention syntax'))).toEqual([]);
  });

  it('allows a bare @ when English also writes one', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'connectionPanel.channelPsksMqttOnlyIndexHint',
      val: 'Verwenden Sie LongFast@1=AQ==. LongFast ohne @ wird Slot 0 zugeordnet.',
      enVal: 'Use LongFast@1=AQ==. LongFast without @ maps to slot 0.',
    });
    expect(issues.filter((issue) => issue.includes('mention syntax'))).toEqual([]);
  });

  it('flags CJK contamination in Italian', () => {
    const issues = localeStringQualityIssues({
      locale: 'it',
      flatKey: 'roomsPanel.syncInterval120',
      val: '每2小时',
      enVal: 'Every 2 hours',
    });
    expectIssue(issues, 'wrong-script contamination');
  });

  it('flags Dutch gaas for English mesh', () => {
    const issues = localeStringQualityIssues({
      locale: 'nl',
      flatKey: 'diagnosticsPanel.noDiagnosticsHealthy',
      val: 'Het gaas ziet er gezond uit!',
      enVal: 'No diagnostics detected. The mesh looks healthy!',
    });
    expectIssue(issues, 'fabric "gaas"');
  });

  it('flags untranslated aclLevelAdmin in roomsPanel', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'roomsPanel.aclLevelAdmin',
      val: 'Admin',
      enVal: 'Admin',
    });
    expectIssue(issues, 'aclLevelAdmin" is still identical to English');
  });

  it('flags stale roomsPanel loginHelp that only says leave empty', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'roomsPanel.loginHelp',
      val: 'Mot de passe invité. Laissez vide pour lecture seule.',
      enVal:
        'Enter the guest password. Default is often "hello". For servers with no guest password, use Continue read-only (Login sends "hello" when the field is empty).',
    });
    expectIssue(issues, 'leave the field empty');
  });

  it('flags translated hello password in roomsPanel loginAllSavedTooltip', () => {
    const issues = localeStringQualityIssues({
      locale: 'tr',
      flatKey: 'roomsPanel.loginAllSavedTooltip',
      val: 'Varsayılan misafir "merhaba"',
      enVal:
        'Queue login for every room in the list (saved password or default guest "hello"; one at a time)',
    });
    expect(issues).toContain('rooms-hello-false-friend:tr');
  });

  it('flags translated hello password in roomsPanel adminLoginHelp', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'roomsPanel.adminLoginHelp',
      val: 'Standard ist oft "Hallo".',
      enVal: 'Enter the room admin password to manage settings and ACLs. Default is often "hello".',
    });
    expect(issues).toContain('rooms-hello-false-friend:de');
  });

  it('flags translated hello password in roomsPanel emptyGuestLoginHint', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'roomsPanel.emptyGuestLoginHint',
      val: 'Leeres Feld: sendet "Hallo" wenn leer.',
      enVal:
        'Empty guest field: use Continue read-only for blank-password servers. Login requires a password and sends "hello" when the field is empty.',
    });
    expect(issues).toContain('rooms-hello-false-friend:de');
  });

  it('flags English Continue read-only in Dutch emptyGuestLoginHint', () => {
    const issues = localeStringQualityIssues({
      locale: 'nl',
      flatKey: 'roomsPanel.emptyGuestLoginHint',
      val: 'Gebruik Continue read-only voor servers.',
      enVal:
        'Empty guest field: use Continue read-only for blank-password servers. Login requires a password and sends "hello" when the field is empty.',
    });
    expectIssue(issues, 'still quotes English "Continue read-only"');
  });

  it('flags Polish Nowość on unreadPosts', () => {
    const issues = localeStringQualityIssues({
      locale: 'pl',
      flatKey: 'roomsPanel.unreadPosts',
      val: '{{count}} Nowość',
      enVal: '{{count}} new',
    });
    expectIssue(issues, 'Nowość');
  });

  it('flags untranslated unreadPosts identical to English', () => {
    const issues = localeStringQualityIssues({
      locale: 'ru',
      flatKey: 'roomsPanel.unreadPosts',
      val: '{{count}} new',
      enVal: '{{count}} new',
    });
    expectIssue(issues, 'unreadPosts" is still identical to English');
  });

  it('allows composeLimit.approaching identical numeric ratio', () => {
    expect(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'chatPanel.composeLimit.approaching',
        val: '{{count}} / {{limit}}',
        enVal: '{{count}} / {{limit}}',
      }),
    ).toEqual([]);
  });

  it('flags English replyRequiresPacketId phrases in Italian', () => {
    const issues = localeStringQualityIssues({
      locale: 'it',
      flatKey: 'chatPanel.replyRequiresPacketId',
      val: 'Reply richiede il messaggio RF packet id (attendere invio ack o refresh chat).',
      enVal: 'Reply requires the message RF packet id (wait for send ack or refresh chat).',
    });
    expectIssue(issues, 'still starts with English');
    expectIssue(issues, 'send ack');
  });

  it('flags membersHeading garbage zdarma', () => {
    const issues = localeStringQualityIssues({
      locale: 'cs',
      flatKey: 'roomsPanel.membersHeading',
      val: 'zdarma',
      enVal: 'Members',
    });
    expectIssue(issues, 'membersHeading looks like auto-translate garbage');
  });

  it('flags wall-poster false friend on membersRecognizedHeading', () => {
    const issues = localeStringQualityIssues({
      locale: 'pl',
      flatKey: 'roomsPanel.membersRecognizedHeading',
      val: 'Rozpoznane plakaty',
      enVal: 'Recognized posters',
    });
    expectIssue(issues, 'wall-poster wording');
  });

  it('flags truncated membersAclFetchFailed without ACL', () => {
    const issues = localeStringQualityIssues({
      locale: 'tr',
      flatKey: 'roomsPanel.membersAclFetchFailed',
      val: 'Alınamadı',
      enVal: 'Could not fetch ACL',
    });
    expectIssue(issues, 'must mention ACL');
  });

  it('flags TV remote false friend on membersAclEmpty', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'roomsPanel.membersAclEmpty',
      val: 'La télécommande « get acl » est souvent en série.',
      enVal: 'No ACL entries returned. Remote `get acl` is often serial-only on room firmware.',
    });
    expectIssue(issues, 'TV-remote false friend');
  });

  it('flags upgradeAccess vers Access in French', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'roomsPanel.upgradeAccess',
      val: 'Mise à niveau vers Access',
      enVal: 'Upgrade access',
    });
    expectIssue(issues, 'vers Access');
  });

  it('flags untranslated queueButton in Russian', () => {
    const issues = localeStringQualityIssues({
      locale: 'ru',
      flatKey: 'chatPanel.queueButton',
      val: 'Queue',
      enVal: 'Queue',
    });
    expectIssue(issues, 'queueButton" is still identical to English');
  });

  it('flags CAT plural-form residue in meshcorePathHashModeShort0', () => {
    const issues = localeStringQualityIssues({
      locale: 'nl',
      flatKey: 'appPanel.meshcorePathHashModeShort0',
      val: '1 Byteplural form: &apos;%1 Bytes&apos;',
      enVal: '1-byte',
    });
    expectIssue(issues, 'CAT/Qt plural-form placeholder residue');
  });

  it('flags brewing-hop false friend on meshcorePathHashMode1Byte', () => {
    const issues = localeStringQualityIssues({
      locale: 'cs',
      flatKey: 'appPanel.meshcorePathHashMode1Byte',
      val: '1 bajt (dědictví, až 64 chmelů)',
      enVal: '1-byte (legacy, up to 64 hops)',
    });
    expectIssue(issues, 'brewing-hop false friend');
  });

  it('flags missing CLI literal in meshcorePathHashModeHint', () => {
    const enHint =
      'Requires companion firmware v1.14.0+ and repeaters on v1.14+ along the path. Pre-1.14 repeaters silently drop multibyte packets. Repeater and room servers can also use CLI: set path.hash.mode {0|1|2}.';
    const issues = localeStringQualityIssues({
      locale: 'ko',
      flatKey: 'appPanel.meshcorePathHashModeHint',
      val: '경로를 따라 v1.14.0+ 펌웨어가 필요합니다. CLI: path.hash.mode {0 | 1 | 2} 설정.',
      enVal: enHint,
    });
    expectIssue(issues, 'meshcorePathHashModeHint must preserve CLI literal');
  });

  it('flags parenthesis-only meshcorePathHashModeShort1', () => {
    const issues = localeStringQualityIssues({
      locale: 'it',
      flatKey: 'appPanel.meshcorePathHashModeShort1',
      val: '(2 byte)',
      enVal: '2-byte',
    });
    expectIssue(issues, 'parenthesis-only MT garbage');
  });

  it('flags physical-shell false friend on reticulumRemote.sections.shell', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'reticulumRemote.sections.shell',
      val: 'Gehäuse',
      enVal: 'Shell',
    });
    expectIssue(issues, 'reticulumRemote shell false friend');
  });

  it('flags seashell false friend on reticulumRemote.sections.shell (ja)', () => {
    const issues = localeStringQualityIssues({
      locale: 'ja',
      flatKey: 'reticulumRemote.sections.shell',
      val: '貝殻',
      enVal: 'Shell',
    });
    expectIssue(issues, 'reticulumRemote shell false friend');
  });

  it('passes command-shell wording on reticulumRemote.sections.shell', () => {
    expect(
      localeStringQualityIssues({
        locale: 'uk',
        flatKey: 'reticulumRemote.sections.shell',
        val: 'Оболонка',
        enVal: 'Shell',
      }),
    ).toEqual([]);
  });

  it('flags dropped rncp utility name in reticulumRemote copy', () => {
    const issues = localeStringQualityIssues({
      locale: 'ru',
      flatKey: 'reticulumRemote.transfer.myReceiveDest',
      val: 'Моё назначение для приёма:',
      enVal: 'My rncp receive destination:',
    });
    expectIssue(issues, 'must preserve Reticulum utility name "rncp"');
  });

  it('flags dropped rncp utility name in chatPanel.rncp copy', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'chatPanel.rncp.destinationLabel',
      val: 'hash de destino',
      enVal: 'rncp destination hash',
    });
    expectIssue(issues, 'must preserve Reticulum utility name "rncp"');
  });

  it('passes when rncp token survives with sentence-initial capitalization', () => {
    expect(
      localeStringQualityIssues({
        locale: 'tr',
        flatKey: 'reticulumRemote.transfer.myReceiveDest',
        val: 'Rncp alma hedefim:',
        enVal: 'My rncp receive destination:',
      }),
    ).toEqual([]);
  });

  it('flags dropped rnsh utility name in reticulumRemote copy', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'reticulumRemote.shell.addressAria',
      val: 'Zielhash',
      enVal: 'rnsh destination hash',
    });
    expectIssue(issues, 'must preserve Reticulum utility name "rnsh"');
  });
});

describe('interpolationPlaceholderIssues', () => {
  it('memoizes placeholderNameSet for identical strings', () => {
    const text = 'Hello {{name}} and {{count}}';
    expect(placeholderNameSet(text)).toBe(placeholderNameSet(text));
  });

  it('flags missing {{count}} when CAT left __ PH0 __ residue', () => {
    const issues = interpolationPlaceholderIssues(
      'Logging in to {{count}} rooms (one at a time)…',
      '__ PH0 __ 개의 객실에 로그인 중…',
    );
    expectIssue(issues, 'placeholder names must match English');
    expectIssue(issues, 'count');
  });

  it('passes when placeholder names match English', () => {
    expect(
      interpolationPlaceholderIssues(
        'Logging in to {{count}} rooms (now: {{name}})…',
        '{{count}} 件のルームにログイン中（現在: {{name}}）…',
      ),
    ).toEqual([]);
  });

  it('flags a digit glued to }} and a duplicated placeholder', () => {
    expect(interpolationPlaceholderIssues('{{count}} min ago', '{{count}}0 분 전')).toEqual(
      expect.arrayContaining([expect.stringContaining('digit glued to }}')]),
    );
    const duplicated = interpolationPlaceholderIssues(
      '{{plotted}} plotted · {{noPosition}} without position',
      '{{plotted}} plotted · {{plotted}} {{noPosition}}',
    );
    expect(duplicated.join('\n')).toContain('placeholder names must match English');
    expect(duplicated.join('\n')).toContain('plotted×2');
  });
});

describe('reticulumPropagation mode-help rewrite drift', () => {
  const enModeHelpAuto =
    'Auto: one-time syncs the best Discovered propagation node (does not add it or change Preferred), then configured remotes, then the local inbox. With no network interfaces, settles local only.';
  const enSyncLocalLoading =
    'The local propagation node is still loading its stored messages. Sync runs on its own once it finishes.';
  const enModeHelpManual =
    'Manual: syncs your Preferred node, or picks the closest added node for that sync when none is preferred. If it fails, the other added nodes are tried, then the local inbox.';

  it('flags stale Preferred-managed Auto help', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'reticulumPropagation.modeHelpAuto',
      val: 'Auto: Preferred wird für Sie verwaltet. Manuelle Bevorzugte Steuerelemente sind deaktiviert.',
      enVal: enModeHelpAuto,
    });
    expectIssue(issues, 'modeHelpAuto is stale');
  });

  it('passes rewritten Auto help', () => {
    expect(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'reticulumPropagation.modeHelpAuto',
        val: 'Auto: synchronisiert einmalig den besten erkannten Ausbreitungsknoten (fügt ihn nicht hinzu und ändert Preferred nicht), dann konfigurierte Remotes, dann den lokalen Posteingang.',
        enVal: enModeHelpAuto,
      }),
    ).toEqual([]);
  });

  it('flags syncLocalLoading when second clause blames sync completion', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'reticulumPropagation.syncLocalLoading',
      val: 'Der lokale Ausbreitungsknoten lädt noch seine gespeicherten Nachrichten. Die Synchronisierung läuft von selbst, sobald sie abgeschlossen ist.',
      enVal: enSyncLocalLoading,
    });
    expectIssue(issues, 'syncLocalLoading pronoun');
  });

  it('passes syncLocalLoading when second clause refers to loading', () => {
    expect(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'reticulumPropagation.syncLocalLoading',
        val: 'Der lokale Ausbreitungsknoten lädt noch seine gespeicherten Nachrichten. Die Synchronisierung startet von selbst, sobald das Laden abgeschlossen ist.',
        enVal: enSyncLocalLoading,
      }),
    ).toEqual([]);
  });

  it('flags Japanese syncLocalLoading when second clause blames sync (no whitespace)', () => {
    const issues = localeStringQualityIssues({
      locale: 'ja',
      flatKey: 'reticulumPropagation.syncLocalLoading',
      val: 'ローカル伝播ノードは保存済みメッセージをまだ読み込んでいます。同期が完了すると自動で実行されます。',
      enVal: enSyncLocalLoading,
    });
    expectIssue(issues, 'syncLocalLoading pronoun');
  });

  it('flags Chinese syncLocalLoading when second clause blames sync (no whitespace)', () => {
    const issues = localeStringQualityIssues({
      locale: 'zh',
      flatKey: 'reticulumPropagation.syncLocalLoading',
      val: '本地传播节点仍在加载其已存储的消息。同步完成后会自行运行。',
      enVal: enSyncLocalLoading,
    });
    expectIssue(issues, 'syncLocalLoading pronoun');
  });

  it('passes Japanese syncLocalLoading when second clause refers to loading', () => {
    expect(
      localeStringQualityIssues({
        locale: 'ja',
        flatKey: 'reticulumPropagation.syncLocalLoading',
        val: 'ローカル伝播ノードは保存済みメッセージをまだ読み込んでいます。読み込みが終わると同期は自動で実行されます。',
        enVal: enSyncLocalLoading,
      }),
    ).toEqual([]);
  });

  it('flags Czech Příručka false friend on modeHelpManual', () => {
    const issues = localeStringQualityIssues({
      locale: 'cs',
      flatKey: 'reticulumPropagation.modeHelpManual',
      val: 'Příručka: synchronizuje váš preferovaný uzel…',
      enVal: enModeHelpManual,
    });
    expectIssue(issues, 'Příručka');
  });
});

describe('roomsPanel login-all false friends (recent MeshCore Rooms)', () => {
  it('flags French chambres plural on loginAllInProgress', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'roomsPanel.loginAllInProgress',
      val: 'Connexion à {{count}} chambres (une à la fois)…',
      enVal: 'Logging in to {{count}} rooms (one at a time)…',
    });
    expectIssue(issues, 'roomsPanel false friend');
    expectIssue(issues, 'salle');
  });

  it('flags German Zimmern on loginAllInProgress', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'roomsPanel.loginAllInProgress',
      val: 'Anmeldung in {{count}} Zimmern (eins nach dem anderen)…',
      enVal: 'Logging in to {{count}} rooms (one at a time)…',
    });
    expectIssue(issues, 'Raum');
  });

  it('flags Dutch kamer on roomsPanel.favorite', () => {
    const issues = localeStringQualityIssues({
      locale: 'nl',
      flatKey: 'roomsPanel.favorite',
      val: 'Favoriete kamer',
      enVal: 'Favorite room',
    });
    expectIssue(issues, 'ruimte');
  });

  it('flags Korean hotel 객실 on roomsPanel.favorite', () => {
    const issues = localeStringQualityIssues({
      locale: 'ko',
      flatKey: 'roomsPanel.favorite',
      val: '즐겨찾는 객실',
      enVal: 'Favorite room',
    });
    expectIssue(issues, '룸');
  });

  it('flags Russian hotel номер on roomsPanel.favorite', () => {
    const issues = localeStringQualityIssues({
      locale: 'ru',
      flatKey: 'roomsPanel.favorite',
      val: 'Любимый номер',
      enVal: 'Favorite room',
    });
    expectIssue(issues, 'комната');
  });

  it('flags Indonesian kamar on roomsPanel.loginAllSavedAria', () => {
    const issues = localeStringQualityIssues({
      locale: 'id',
      flatKey: 'roomsPanel.loginAllSavedAria',
      val: 'Masuk ke semua server kamar yang disimpan',
      enVal: 'Log in to all saved room servers',
    });
    expectIssue(issues, 'ruangan');
  });

  it('flags Italian hotel camera on roomsPanel.favorite', () => {
    const issues = localeStringQualityIssues({
      locale: 'it',
      flatKey: 'roomsPanel.favorite',
      val: 'Camera preferita',
      enVal: 'Favorite room',
    });
    expectIssue(issues, 'sala');
    expectIssue(issues, 'camera');
  });

  it('flags spaced CAT __ PH 0 __ on roomsPanel.loggingInQueue', () => {
    const issues = localeStringQualityIssues({
      locale: 'ja',
      flatKey: 'roomsPanel.loggingInQueue',
      val: '__ PH 0 __ ROOMS （現在： __ PH 1 __ ）にログインしています…',
      enVal: 'Logging in to {{count}} rooms (now: {{name}})…',
    });
    expectIssue(issues, 'CAT/XLIFF __ PH __ placeholder residue');
  });

  it('passes valid MeshCore Room login-all strings', () => {
    expect(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'roomsPanel.loginAllInProgress',
        val: 'Anmeldung in {{count}} Räumen (eins nach dem anderen)…',
        enVal: 'Logging in to {{count}} rooms (one at a time)…',
      }),
    ).toEqual([]);
    expect(
      localeStringQualityIssues({
        locale: 'ja',
        flatKey: 'roomsPanel.loginAllInProgress',
        val: '{{count}} 件のルームにログイン中（1件ずつ）…',
        enVal: 'Logging in to {{count}} rooms (one at a time)…',
      }),
    ).toEqual([]);
  });
});

describe('nodeListPanelConnectionCrossKeyIssues', () => {
  it('flags Turkish present bağlanır on connectedViaRfAndMqttTooltip', () => {
    const issues = nodeListPanelConnectionCrossKeyIssues('tr', {
      'nodeListPanel.mqttConnectedTooltip': 'MQTT aracılığıyla bağlanıldı',
      'nodeListPanel.connectedViaRfAndMqttTooltip': 'RF ve MQTT ile bağlanır',
    });
    expectIssue(issues, 'bağlanır');
  });

  it('flags German Anbindung on connectedViaRfAndMqttTooltip', () => {
    const issues = nodeListPanelConnectionCrossKeyIssues('de', {
      'nodeListPanel.mqttConnectedTooltip': 'Verbunden über MQTT',
      'nodeListPanel.connectedViaRfAndMqttTooltip': 'Anbindung über RF und MQTT',
    });
    expectIssue(issues, 'Anbindung');
  });

  it('flags Polish Połączony on connectedViaRfAndMqttTooltip', () => {
    const issues = nodeListPanelConnectionCrossKeyIssues('pl', {
      'nodeListPanel.mqttConnectedTooltip': 'Połączono poprzez MQTT',
      'nodeListPanel.connectedViaRfAndMqttTooltip': 'Połączony przez RF i MQTT',
    });
    expectIssue(issues, 'Połączony');
  });

  it('passes when connection tooltips are consistent', () => {
    expect(
      nodeListPanelConnectionCrossKeyIssues('de', {
        'nodeListPanel.mqttConnectedTooltip': 'Verbunden über MQTT',
        'nodeListPanel.connectedViaRfAndMqttTooltip': 'Verbunden über RF und MQTT',
      }),
    ).toEqual([]);
  });
});

describe('roomsSavedPasswordsCrossKeyIssues', () => {
  const enFlat = {
    'roomsPanel.legendNotSaved': 'No saved password',
    'roomsPanel.legendSaved': 'Password saved',
    'roomsPanel.stopAutoLogin': 'Stop auto-login',
    'roomsPanel.badgeAutoLogin': 'Auto-login',
  };

  it('flags legendNotSaved identical to legendSaved', () => {
    const issues = roomsSavedPasswordsCrossKeyIssues(
      {
        'roomsPanel.legendNotSaved': 'Wachtwoord opgeslagen',
        'roomsPanel.legendSaved': 'Wachtwoord opgeslagen',
      },
      enFlat,
    );
    expectIssue(issues, 'legendNotSaved must differ');
  });

  it('flags legendNotSaved reusing English legendSaved wording', () => {
    const issues = roomsSavedPasswordsCrossKeyIssues(
      { 'roomsPanel.legendNotSaved': 'Password saved' },
      enFlat,
    );
    expectIssue(issues, 'must not reuse legendSaved');
  });

  it('flags stopAutoLogin duplicating badgeAutoLogin', () => {
    const issues = roomsSavedPasswordsCrossKeyIssues(
      {
        'roomsPanel.stopAutoLogin': 'Acceso automático',
        'roomsPanel.badgeAutoLogin': 'Acceso automático',
      },
      enFlat,
    );
    expectIssue(issues, 'must not duplicate badgeAutoLogin');
  });
});

describe('roomsSidebarMarkerCrossKeyIssues', () => {
  const enFlat = {
    'roomsPanel.statusLoggedInSession': 'Logged in',
    'roomsPanel.legendLoggedIn': 'Logged in',
  };

  it('flags statusLoggedInSession that differs from legendLoggedIn', () => {
    const issues = roomsSidebarMarkerCrossKeyIssues(
      {
        'roomsPanel.statusLoggedInSession': 'Přihlášení',
        'roomsPanel.legendLoggedIn': 'Přihlášen',
      },
      enFlat,
    );
    expectIssue(issues, 'must match legendLoggedIn');
  });
});

describe('roomsPanel saved passwords per-key quality', () => {
  it('flags Polish autofill false friend on savedPasswordsHeading', () => {
    const issues = localeStringQualityIssues({
      locale: 'pl',
      flatKey: 'roomsPanel.savedPasswordsHeading',
      val: 'Automatyczne wypełnianie pola z hasłem',
      enVal: 'Saved passwords',
    });
    expectIssue(issues, 'browser autofill');
  });

  it('flags Czech noun Přihlášení on legendLoggedIn', () => {
    const issues = localeStringQualityIssues({
      locale: 'cs',
      flatKey: 'roomsPanel.legendLoggedIn',
      val: 'Přihlášení',
      enVal: 'Logged in',
    });
    expectIssue(issues, 'Přihlášen');
  });

  it('flags Czech noun Přihlášení on statusLoggedInSession', () => {
    const issues = localeStringQualityIssues({
      locale: 'cs',
      flatKey: 'roomsPanel.statusLoggedInSession',
      val: 'Přihlášení',
      enVal: 'Logged in',
    });
    expectIssue(issues, 'Přihlášen');
  });

  it('flags untranslated Sky half-circle on legendSavedTooltip', () => {
    const issues = localeStringQualityIssues({
      locale: 'nl',
      flatKey: 'roomsPanel.legendSavedTooltip',
      val: 'Sky half-circle — wachtwoord opgeslagen',
      enVal: 'Sky half-circle — password stored; log in to open a session',
    });
    expectIssue(issues, 'Sky half-circle');
  });

  it('flags leave-space false friend on legendLoggedInTooltip', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'roomsPanel.legendLoggedInTooltip',
      val: 'Punto verde (dejar espacio si el servidor está offline)',
      enVal: 'Green dot — active client session (leave room if the server is offline)',
    });
    expectIssue(issues, 'leave space');
  });

  it('flags French pièce on roomsPanel sidebar tooltip', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'roomsPanel.legendNotSavedTooltip',
      val: 'Cercle vide — aucun mot de passe pour cette pièce',
      enVal: 'Empty circle — no password stored for this room',
    });
    expectIssue(issues, 'pièce');
  });

  it('flags Turkish danışan on statusLoggedInSessionTooltip', () => {
    const issues = localeStringQualityIssues({
      locale: 'tr',
      flatKey: 'roomsPanel.statusLoggedInSessionTooltip',
      val: 'Aktif danışan oturumu.',
      enVal:
        'Active client session. It persists until you leave the room or disconnect. If the room server is unreachable, leave and log in again when it is back.',
    });
    expectIssue(issues, 'danışan');
  });

  it('flags statusPasswordSaved missing sky marker parenthetical', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'roomsPanel.statusPasswordSaved',
      val: 'Passwort für diesen Raum gespeichert.',
      enVal: 'Password saved for this room (sky marker when not logged in).',
    });
    expectIssue(issues, 'sky-blue sidebar marker');
  });

  it('flags sidebarLegendTitle without marker wording', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'roomsPanel.sidebarLegendTitle',
      val: 'Raumstatus',
      enVal: 'Room status markers',
    });
    expectIssue(issues, 'sidebar markers');
  });

  it('flags simplified Chinese 登陆 on badgeAutoLogin', () => {
    const issues = localeStringQualityIssues({
      locale: 'zh',
      flatKey: 'roomsPanel.badgeAutoLogin',
      val: '自动登陆',
      enVal: 'Auto-login',
    });
    expectIssue(issues, '登录');
  });

  const enReduceMotion = 'Reduce motion';
  const enReduceMotionDesc =
    'Disables animated icons and decorative effects. Loading spinners and connection status indicators still animate.';

  it('flags Spanish girador de carga on reduceMotionDesc', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'appPanel.reduceMotionDesc',
      val: 'Los giradores de carga siguen animados.',
      enVal: enReduceMotionDesc,
    });
    expectIssue(issues, 'girador de carga');
  });

  it('flags Dutch still active on reduceMotionDesc', () => {
    const issues = localeStringQualityIssues({
      locale: 'nl',
      flatKey: 'appPanel.reduceMotionDesc',
      val: 'Spinners blijft actief.',
      enVal: enReduceMotionDesc,
    });
    expectIssue(issues, 'blijft actief');
  });

  it('flags pt-BR plural imperative on reduceMotion', () => {
    const issues = localeStringQualityIssues({
      locale: 'pt-BR',
      flatKey: 'appPanel.reduceMotion',
      val: 'Reduzam o movimento',
      enVal: enReduceMotion,
    });
    expectIssue(issues, 'Reduzam');
  });

  it('flags Chinese 运动 on reduceMotion', () => {
    const issues = localeStringQualityIssues({
      locale: 'zh',
      flatKey: 'appPanel.reduceMotion',
      val: '减少运动',
      enVal: enReduceMotion,
    });
    expectIssue(issues, '运动');
  });

  it('passes fixed reduceMotionDesc in Spanish', () => {
    expect(
      localeStringQualityIssues({
        locale: 'es',
        flatKey: 'appPanel.reduceMotionDesc',
        val: 'Los indicadores de carga siguen animándose.',
        enVal: enReduceMotionDesc,
      }),
    ).toEqual([]);
  });

  it('flags pl dayYesterday left in English', () => {
    const issues = localeStringQualityIssues({
      locale: 'pl',
      flatKey: 'chatPanel.dayYesterday',
      val: 'Yesterday',
      enVal: 'Yesterday',
    });
    expectIssue(issues, 'dayYesterday must be "Wczoraj"');
  });

  it('flags uk outboxStatusSending bookmark false friend', () => {
    const issues = localeStringQualityIssues({
      locale: 'uk',
      flatKey: 'chatPanel.outboxStatusSending',
      val: 'Заклад,',
      enVal: 'Sending…',
    });
    expectIssue(issues, 'bookmark "Заклад"');
  });

  it('flags zh retryOutbox challenge false friend', () => {
    const issues = localeStringQualityIssues({
      locale: 'zh',
      flatKey: 'chatPanel.retryOutbox',
      val: '再次挑战',
      enVal: 'Retry',
    });
    expectIssue(issues, 'retryOutbox must be "重试"');
  });

  it('passes fixed chatPanel outbox strings', () => {
    expect(
      localeStringQualityIssues({
        locale: 'zh',
        flatKey: 'chatPanel.retryOutbox',
        val: '重试',
        enVal: 'Retry',
      }),
    ).toEqual([]);
  });

  const enMeshcoreDistanceFilterHint =
    'You have {{count}} contacts with GPS on the map. Enable the distance filter in App → Appearance to focus on nearby nodes.';
  const enImportSchemaTooNew =
    'This database file requires a newer Mesh-Client (schema {{dbVersion}}). This build supports schema {{appVersion}} or older. Install the latest release and try again.';

  it('flags untranslated App → Appearance in meshcoreDistanceFilterHint', () => {
    const issues = localeStringQualityIssues({
      locale: 'ja',
      flatKey: 'toasts.meshcoreDistanceFilterHint',
      val: 'App → Appearanceで距離フィルターを有効にしてください。',
      enVal: enMeshcoreDistanceFilterHint,
    });
    expectIssue(issues, 'App → Appearance');
  });

  it('flags App App MT garbage in meshcoreDistanceFilterHint', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'toasts.meshcoreDistanceFilterHint',
      val: 'Activez le filtre dans App App App → Appearance.',
      enVal: enMeshcoreDistanceFilterHint,
    });
    expectIssue(issues, 'App App');
  });

  it('flags orphan arrow navigation in meshcoreDistanceFilterHint', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'toasts.meshcoreDistanceFilterHint',
      val: 'Aktivieren Sie den Filter in → Erscheinungsbild.',
      enVal: enMeshcoreDistanceFilterHint,
    });
    expectIssue(issues, 'orphan "→" navigation');
  });

  it('flags spaced Mesh-Client in importSchemaTooNew', () => {
    const issues = localeStringQualityIssues({
      locale: 'id',
      flatKey: 'appPanel.importSchemaTooNew',
      val: 'File ini memerlukan Mesh - Client yang lebih baru (skema {{dbVersion}}).',
      enVal: enImportSchemaTooNew,
    });
    expectIssue(issues, 'Mesh-Client');
  });

  const enDebugSnapshotCopied = 'Debug snapshot copied to clipboard';
  const enDebugSnapshotFailed = 'Could not copy debug snapshot';

  it('flags French Déboguer imperative on debugSnapshotCopied', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'appPanel.debugSnapshotCopied',
      val: "Déboguer l'instantané copié dans le presse-papiers",
      enVal: enDebugSnapshotCopied,
    });
    expectIssue(issues, 'debugSnapshotCopied false friend');
  });

  it('flags pt-BR Depurar imperative on debugSnapshotCopied', () => {
    const issues = localeStringQualityIssues({
      locale: 'pt-BR',
      flatKey: 'appPanel.debugSnapshotCopied',
      val: 'Depurar instantâneo copiado para a área de transferência',
      enVal: enDebugSnapshotCopied,
    });
    expectIssue(issues, 'debugSnapshotCopied false friend');
  });

  it('flags Korean scrambled word order on debugSnapshotCopied', () => {
    const issues = localeStringQualityIssues({
      locale: 'ko',
      flatKey: 'appPanel.debugSnapshotCopied',
      val: '클립보드에 복사된 스냅샷 디버그',
      enVal: enDebugSnapshotCopied,
    });
    expectIssue(issues, 'debugSnapshotCopied false friend');
  });

  it('flags Dutch mixed EN snapshot on debugSnapshotCopied', () => {
    const issues = localeStringQualityIssues({
      locale: 'nl',
      flatKey: 'appPanel.debugSnapshotCopied',
      val: 'Foutopsporing snapshot gekopieerd naar klembord',
      enVal: enDebugSnapshotCopied,
    });
    expectIssue(issues, 'debugSnapshot mixed EN snapshot');
  });

  it('flags French EN snapshot on debugSnapshotFailed', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'appPanel.debugSnapshotFailed',
      val: 'Impossible de copier le snapshot de débogage',
      enVal: enDebugSnapshotFailed,
    });
    expectIssue(issues, 'debugSnapshot mixed EN snapshot');
  });

  it('flags German Fehlerbehebungs term on debugSnapshotFailed', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'appPanel.debugSnapshotFailed',
      val: 'Fehlerbehebungs-Snapshot konnte nicht kopiert werden',
      enVal: enDebugSnapshotFailed,
    });
    expectIssue(issues, 'Debug-Snapshot" consistently');
  });

  it('flags Indonesian clipboard on debugSnapshotCopied', () => {
    const issues = localeStringQualityIssues({
      locale: 'id',
      flatKey: 'appPanel.debugSnapshotCopied',
      val: 'Snapshot debug disalin ke clipboard',
      enVal: enDebugSnapshotCopied,
    });
    expectIssue(issues, 'papan klip');
  });

  it('passes fixed debugSnapshotCopied in French', () => {
    expect(
      localeStringQualityIssues({
        locale: 'fr',
        flatKey: 'appPanel.debugSnapshotCopied',
        val: 'Instantané de débogage copié dans le presse-papiers',
        enVal: enDebugSnapshotCopied,
      }),
    ).toEqual([]);
  });

  it('passes fixed debugSnapshotCopied in Korean', () => {
    expect(
      localeStringQualityIssues({
        locale: 'ko',
        flatKey: 'appPanel.debugSnapshotCopied',
        val: '디버그 스냅샷이 클립보드에 복사되었습니다',
        enVal: enDebugSnapshotCopied,
      }),
    ).toEqual([]);
  });

  it('passes fixed debugSnapshotCopied in Dutch', () => {
    expect(
      localeStringQualityIssues({
        locale: 'nl',
        flatKey: 'appPanel.debugSnapshotCopied',
        val: 'Debug-snapshot gekopieerd naar klembord',
        enVal: enDebugSnapshotCopied,
      }),
    ).toEqual([]);
  });

  it('passes fixed debugSnapshotCopied in pt-BR', () => {
    expect(
      localeStringQualityIssues({
        locale: 'pt-BR',
        flatKey: 'appPanel.debugSnapshotCopied',
        val: 'Instantâneo de depuração copiado para a área de transferência',
        enVal: enDebugSnapshotCopied,
      }),
    ).toEqual([]);
  });

  it('passes fixed debugSnapshotFailed in German', () => {
    expect(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'appPanel.debugSnapshotFailed',
        val: 'Debug-Snapshot konnte nicht kopiert werden',
        enVal: enDebugSnapshotFailed,
      }),
    ).toEqual([]);
  });

  it('passes fixed debugSnapshotCopied in Indonesian', () => {
    expect(
      localeStringQualityIssues({
        locale: 'id',
        flatKey: 'appPanel.debugSnapshotCopied',
        val: 'Snapshot debug disalin ke papan klip',
        enVal: enDebugSnapshotCopied,
      }),
    ).toEqual([]);
  });

  it('passes fixed meshcoreDistanceFilterHint in Japanese', () => {
    expect(
      localeStringQualityIssues({
        locale: 'ja',
        flatKey: 'toasts.meshcoreDistanceFilterHint',
        val: '地図上にGPS付きの連絡先が{{count}}件あります。アプリ → 外観で距離フィルターを有効にしてください。',
        enVal: enMeshcoreDistanceFilterHint,
      }),
    ).toEqual([]);
  });

  it('flags nl advertentie on floodAdvertTypeLabel', () => {
    const issues = localeStringQualityIssues({
      locale: 'nl',
      flatKey: 'appPanel.floodAdvertTypeLabel',
      val: 'Advertentietype',
      enVal: 'Advert type',
    });
    expectIssue(issues, 'mesh-advert false friend');
  });

  it('flags CAT dot padding in rawPacketLog.payloadLabel', () => {
    const issues = localeStringQualityIssues({
      locale: 'id',
      flatKey: 'rawPacketLog.payloadLabel',
      val: 'Payload .................................................................... ',
      enVal: 'Payload',
    });
    expectIssue(issues, 'CAT dot-padding garbage');
  });

  it('flags missing TRANSPORT_FLOOD token in rawPacketLog.transportCodesAbsent', () => {
    const enVal =
      'No regional transport codes ({{route}} route — only TRANSPORT_FLOOD / TRANSPORT_DIRECT carry scope/return).';
    const issues = localeStringQualityIssues({
      locale: 'zh',
      flatKey: 'rawPacketLog.transportCodesAbsent',
      val: '无区域运输代码（ {{route}}路线—仅运输_洪水/运输_直接运输范围/回程）。',
      enVal,
    });
    expectIssue(issues, 'preserve protocol token "TRANSPORT_FLOOD"');
  });

  it('flags uk teleport false friend on transportHeading', () => {
    const issues = localeStringQualityIssues({
      locale: 'uk',
      flatKey: 'rawPacketLog.transportHeading',
      val: 'Телепортувати',
      enVal: 'Transport',
    });
    expectIssue(issues, 'teleport');
  });

  it('flags non-verbatim RX in rawPacketLog.reticulum.rx', () => {
    const issues = localeStringQualityIssues({
      locale: 'cs',
      flatKey: 'rawPacketLog.reticulum.rx',
      val: 'Recept',
      enVal: 'RX',
    });
    expectIssue(issues, 'rawPacketLog reticulum rx must stay verbatim "RX"');
  });

  it('flags CAT ph tag in rawPacketLog.reticulum.rx', () => {
    const issues = localeStringQualityIssues({
      locale: 'pt-BR',
      flatKey: 'rawPacketLog.reticulum.rx',
      val: 'RX<ph x="1" type="x-unknown"/>',
      enVal: 'RX',
    });
    expectIssue(issues, 'CAT/XLIFF/Memsource XML residue');
  });

  it('flags punctuation-only rawPacketLog.reticulum.destination', () => {
    const issues = localeStringQualityIssues({
      locale: 'tr',
      flatKey: 'rawPacketLog.reticulum.destination',
      val: ':',
      enVal: 'Destination',
    });
    expectIssue(issues, 'punctuation-only garbage');
  });

  it('flags bare PH 0 in reticulumTopology.hopBadge', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'reticulumTopology.hopBadge',
      val: 'PH 0',
      enVal: '{{count}}h',
    });
    expectIssue(issues, 'hopBadge must preserve {{count}} placeholder');
  });

  it('flags untranslated reticulumTopology.self', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'reticulumTopology.self',
      val: 'You',
      enVal: 'You',
    });
    expectIssue(issues, 'reticulumTopology.self must be translated');
  });

  it('flags HTML span residue in rawPacketLog.reticulum.packetType', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'rawPacketLog.reticulum.packetType',
      val: '<span>Tipo de bulto</span>',
      enVal: 'Packet type',
    });
    expectIssue(issues, 'HTML tag residue');
  });

  it('flags inverted French flasher.noSerialPorts', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'flasher.noSerialPorts',
      val: 'Ports USB-série trouvés :',
      enVal: 'No USB serial ports found.',
    });
    expectIssue(issues, 'must express absence');
  });

  const enEsp32FlashStalled =
    'Firmware transfer stalled with no progress. Try another USB cable or port, enter bootloader mode (hold BOOT, tap RESET), and flash again.';

  it('flags blink false friend in esp32FlashStalled', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'flasher.errors.esp32FlashStalled',
      val: '... blinken Sie erneut.',
      enVal: enEsp32FlashStalled,
    });
    expectIssue(issues, 'firmware-flash wording, not LED blink verbs');
  });

  it('passes esp32FlashStalled with firmware-flash wording', () => {
    expect(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'flasher.errors.esp32FlashStalled',
        val: '... flashen Sie erneut (BOOT, RESET).',
        enVal: enEsp32FlashStalled,
      }),
    ).toEqual([]);
  });

  const enEsp32ReadStalled =
    'Reading flash stalled with no progress. Try another USB cable or port, enter bootloader mode (hold BOOT, tap RESET), and back up again.';

  it.each([
    ['de', 'flasher.backingUp', 'Leseblitz… {{progress}}%', 'Reading flash… {{progress}}%'],
    ['cs', 'flasher.errors.esp32ReadStalled', 'Blesk pro čtení (BOOT, RESET).', enEsp32ReadStalled],
    ['zh', 'flasher.backingUp', '正在读取闪光灯… {{progress}}%', 'Reading flash… {{progress}}%'],
    ['ru', 'flasher.backingUp', 'Чтение вспышки… {{progress}}%', 'Reading flash… {{progress}}%'],
  ])('flags camera-flash false friend in %s %s', (locale, flatKey, val, enVal) => {
    expectIssue(
      localeStringQualityIssues({ locale, flatKey, val, enVal }),
      'not camera flash, lightning, or LED blink',
    );
  });

  it('flags translated BOOT/RESET labels in flasher backup copy', () => {
    const issues = localeStringQualityIssues({
      locale: 'ja',
      flatKey: 'flasher.errors.esp32ReadStalled',
      val: 'フラッシュの読み取りが停止しました（ブートを長押し、リセットをタップ）。',
      enVal: enEsp32ReadStalled,
    });
    expectIssue(issues, 'preserve literal button labels BOOT and RESET');
  });

  it('passes flasher backup copy with flash-memory wording and literal labels', () => {
    expect(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'flasher.errors.esp32ReadStalled',
        val: 'Lesen des Flash-Speichers blockiert (BOOT gedrückt halten, RESET antippen).',
        enVal: enEsp32ReadStalled,
      }),
    ).toEqual([]);
  });

  const enRnodeCommandTimeout =
    'The device stopped responding over serial. Unplug other apps using the port, wait for the board to finish booting, then retry.';

  it('flags garbled unplug phrasing in rnodeCommandTimeout', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'flasher.errors.rnodeCommandTimeout',
      val: 'Trennen Sie andere Apps über den Port.',
      enVal: enRnodeCommandTimeout,
    });
    expectIssue(issues, 'close other apps using the serial port');
  });

  const enMeshcoreOpenWireCompatHint =
    'When enabled, mesh-client sends keyed text replies (@[Name#key]), compact r: reactions, and g: Giphy GIFs. This may not match the official companion wire format; receivers need MeshCore Open-aware clients.';

  it('flags spaced @[Name#key] token in meshcoreOpenWireCompatHint', () => {
    const issues = localeStringQualityIssues({
      locale: 'zh',
      flatKey: 'appPanel.meshcoreOpenWireCompatHint',
      val: '启用后发送（ @ [Name # key] ）',
      enVal: enMeshcoreOpenWireCompatHint,
    });
    expectIssue(issues, 'meshcoreOpenWire protocol token');
  });

  it('flags companion wire metal false friend in Dutch meshcoreOpenWireCompatHint', () => {
    const issues = localeStringQualityIssues({
      locale: 'nl',
      flatKey: 'appPanel.meshcoreOpenWireCompatHint',
      val: 'metaaldraadformaat',
      enVal: enMeshcoreOpenWireCompatHint,
    });
    expectIssue(issues, 'companion wire false friend');
  });

  it('flags Open-aware English residue in meshcoreOpenWireCompatHint', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'appPanel.meshcoreOpenWireCompatHint',
      val: 'clientes MeshCore Open-aware',
      enVal: enMeshcoreOpenWireCompatHint,
    });
    expectIssue(issues, 'translate "Open-aware"');
  });

  it('flags Przerwa open-wire title false friend', () => {
    const issues = localeStringQualityIssues({
      locale: 'pl',
      flatKey: 'appPanel.meshcoreOpenWireExperimentalTitle',
      val: 'Przerwa w przewodzie MeshCore (eksperymentalnie)',
      enVal: 'MeshCore Open wire (experimental)',
    });
    expectIssue(issues, 'open wire title false friend');
  });

  it('flags mesh - client spacing in unrelated keys when English uses mesh-client', () => {
    const issues = localeStringQualityIssues({
      locale: 'id',
      flatKey: 'modulePanel.fields.mqttProxyGatewayHint',
      val: 'mesh - client menjembatani',
      enVal: 'With proxy enabled, mesh-client bridges broker traffic via MqttClientProxyMessage.',
    });
    expectIssue(issues, 'use "mesh-client" without spaces');
  });

  it('passes fixed meshcoreOpenWireCompatHint in German', () => {
    expect(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'appPanel.meshcoreOpenWireCompatHint',
        val: 'Wenn aktiviert, sendet mesh-client Schlüssel-Textantworten (@[Name#key]), kompakte r:-Reaktionen und g:-Giphy-GIFs. Das entspricht möglicherweise nicht dem offiziellen Companion-Wire-Format; Empfänger benötigen MeshCore-Open-kompatible Clients.',
        enVal: enMeshcoreOpenWireCompatHint,
      }),
    ).toEqual([]);
  });

  it('flags Portuguese porto in Spanish serialReselectAction', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'connectionBanner.serialReselectAction',
      val: 'Seleccionar porto serie',
      enVal: 'Select serial port',
    });
    expectIssue(issues, 'serialReselectAction false friend');
  });

  it('flags COM ellipsis garbage in Turkish serialReselectAction', () => {
    const issues = localeStringQualityIssues({
      locale: 'tr',
      flatKey: 'connectionBanner.serialReselectAction',
      val: 'COM… seri portunu seçin',
      enVal: 'Select serial port',
    });
    expectIssue(issues, 'COM…');
  });

  it('flags bare GIF kosong false friend in Indonesian meshcoreGifHint', () => {
    const issues = localeStringQualityIssues({
      locale: 'id',
      flatKey: 'chatPanel.meshcoreGifHint',
      val: 'id GIF kosong',
      enVal: 'Paste a Giphy page URL, media URL, g:ID, or bare GIF id.',
    });
    expectIssue(issues, 'meshcoreGifHint bare-id false friend');
  });

  it('flags contact false friend on Ukrainian meshcoreReactionEmojiOption', () => {
    const issues = localeStringQualityIssues({
      locale: 'uk',
      flatKey: 'chatPanel.meshcoreReactionEmojiOption',
      val: "Зв'яжіться з {{emoji}}",
      enVal: 'React with {{emoji}}',
    });
    expectIssue(issues, 'meshcoreReaction false friend');
  });

  it('flags fabric maasreactie in Dutch meshcoreReactionPickerLabel', () => {
    const issues = localeStringQualityIssues({
      locale: 'nl',
      flatKey: 'chatPanel.meshcoreReactionPickerLabel',
      val: 'Kies een maasreactie',
      enVal: 'Choose mesh reaction',
    });
    expectIssue(issues, 'maasreactie');
  });

  it('flags hotel stanze in Italian roomsPanel collapseRoomList', () => {
    const issues = localeStringQualityIssues({
      locale: 'it',
      flatKey: 'roomsPanel.collapseRoomList',
      val: "Comprimi l'elenco delle stanze",
      enVal: 'Collapse room list',
    });
    expectIssue(issues, 'hotel "stanze"');
  });

  it('flags broken Ukrainian apostrophe spacing', () => {
    const issues = localeStringQualityIssues({
      locale: 'uk',
      flatKey: 'connectionBanner.serialReselect',
      val: "Серійне з 'єднання USB втрачено",
      enVal: 'USB serial connection lost — select your device again',
    });
    expectIssue(issues, 'Ukrainian apostrophe words must not have a space');
  });

  it('flags spaced reticulum sidecar build command', () => {
    const enVal =
      'Reticulum sidecar not built. From the mesh-client repo run `pnpm run reticulum:sidecar:build` (requires Rust).';
    const issues = localeStringQualityIssues({
      locale: 'ko',
      flatKey: 'connectionPanel.reticulumSidecarMissing',
      val: 'Sidecar missing. Run `pnpm run reticulum: sidecar: build` (Rust).',
      enVal,
    });
    expectIssue(issues, 'reticulum sidecar build command must appear exactly');
  });

  it('flags Rust translated as corrosion in reticulumSidecarMissing', () => {
    const enVal =
      'Reticulum sidecar not built. From the mesh-client repo run `pnpm run reticulum:sidecar:build` (requires Rust).';
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'connectionPanel.reticulumSidecarMissing',
      val: 'Sidecar no construido. Ejecute `pnpm run reticulum:sidecar:build` (requiere óxido).',
      enVal,
    });
    expectIssue(issues, 'reticulum sidecar Rust false friend');
  });

  it('allows Interface cognate for reticulumNetworkUnknown', () => {
    expect(
      localeStringQualityIssues({
        locale: 'fr',
        flatKey: 'connectionPanel.reticulumNetworkUnknown',
        val: 'Interface',
        enVal: 'Interface',
      }),
    ).toEqual([]);
  });

  it('flags German parallax false friend on reticulum disable', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'connectionPanel.reticulumInterfaces.disable',
      val: 'Horizontaler Parallaxeffekt',
      enVal: 'Disable',
    });
    expectIssue(issues, 'parallax');
  });

  it('flags untranslated reticulumStackRunning', () => {
    const issues = localeStringQualityIssues({
      locale: 'it',
      flatKey: 'connectionPanel.reticulumStackRunning',
      val: 'Stack running',
      enVal: 'Stack running',
    });
    expectIssue(issues, 'still identical to English');
  });

  it('flags Italian pressure false friend on reticulumPeers.name', () => {
    const issues = localeStringQualityIssues({
      locale: 'it',
      flatKey: 'connectionPanel.reticulumPeers.name',
      val: 'Pressione',
      enVal: 'Peer',
    });
    expectIssue(issues, 'reticulum peer name false friend');
  });

  it('flags Russian chimney stack false friend on reticulumStackRunning', () => {
    const issues = localeStringQualityIssues({
      locale: 'ru',
      flatKey: 'connectionPanel.reticulumStackRunning',
      val: 'Работает дымовая труба',
      enVal: 'Stack running',
    });
    expectIssue(issues, 'reticulum stack running false friend');
  });

  it('flags Polish road-barrier false friend on reticulumStopStack', () => {
    const issues = localeStringQualityIssues({
      locale: 'pl',
      flatKey: 'connectionPanel.reticulumStopStack',
      val: 'Stos ograniczników',
      enVal: 'Stop stack',
    });
    expectIssue(issues, 'reticulum stop stack false friend');
  });

  it('flags Russian Edit false friend on reticulum enable', () => {
    const issues = localeStringQualityIssues({
      locale: 'ru',
      flatKey: 'connectionPanel.reticulumInterfaces.enable',
      val: 'Редактировать',
      enVal: 'Enable',
    });
    expectIssue(issues, 'reticulum enable false friend');
  });

  it('flags Korean inquiry false friend on emptySelectDm', () => {
    const issues = localeStringQualityIssues({
      locale: 'ko',
      flatKey: 'chatPanel.emptySelectDm',
      val: '위의 문의를 선택하세요.',
      enVal:
        'Reticulum chat is direct message only. Pick a contact above or open one from the Nodes tab.',
    });
    expectIssue(issues, 'chatPanel reticulum contact false friend');
  });

  it('flags Ukrainian sensor false friend on peerDetailModal probeHops', () => {
    const issues = localeStringQualityIssues({
      locale: 'uk',
      flatKey: 'peerDetailModal.probeHops',
      val: 'Датчик OK — {{hops}} стрибок(и).',
      enVal: 'Probe OK — {{hops}} hop(s).',
    });
    expectIssue(issues, 'peerDetailModal probe false friend');
  });

  it('flags statistical average false friend on peerListPanel.pathsMedium', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'peerListPanel.pathsMedium',
      val: 'Moyenne',
      enVal: 'Medium',
    });
    expectIssue(issues, 'peerListPanel.pathsMedium false friend');
  });

  it('flags English leak on peerListPanel.pathsActiveBadge', () => {
    const issues = localeStringQualityIssues({
      locale: 'zh',
      flatKey: 'peerListPanel.pathsActiveBadge',
      val: 'Active',
      enVal: 'Active',
    });
    expectIssue(issues, 'still identical to English');
  });

  it('flags RF token expansion on peerListPanel.pathsPreferRf', () => {
    const issues = localeStringQualityIssues({
      locale: 'cs',
      flatKey: 'peerListPanel.pathsPreferRf',
      val: 'regionální facilitátor',
      enVal: 'RF',
    });
    expectIssue(issues, 'pathsPreferRf must keep the RF protocol token');
  });

  it('flags Ukrainian connection false friend on reticulumPing.failed', () => {
    const issues = localeStringQualityIssues({
      locale: 'uk',
      flatKey: 'reticulumPing.failed',
      val: "Помилка зв 'язку: {{error}}",
      enVal: 'Ping failed: {{error}}',
    });
    expectIssue(issues, 'reticulumPing.failed must mention ping');
  });

  it('flags HTML entity residue on nameLabel', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'connectionPanel.reticulumIdentity.nameLabel',
      val: 'Nom :&#10;',
      enVal: 'Name:',
    });
    expectIssue(issues, 'HTML numeric entity residue');
  });

  it('flags CAT sample name on nameLabel', () => {
    const issues = localeStringQualityIssues({
      locale: 'id',
      flatKey: 'connectionPanel.reticulumIdentity.nameLabel',
      val: 'Name: Gerald Abram Foeh Junior',
      enVal: 'Name:',
    });
    expectIssue(issues, 'nameLabel must be a short');
  });

  it('flags CAT XML residue on reticulumPing.run', () => {
    const issues = localeStringQualityIssues({
      locale: 'id',
      flatKey: 'reticulumPing.run',
      val: '<primary><command>ping</command></primary>',
      enVal: 'Ping',
    });
    expectIssue(issues, 'CAT/XLIFF/Memsource XML residue');
  });

  it('flags bracket [Data] placeholder on reticulumSendDelivered', () => {
    const issues = localeStringQualityIssues({
      locale: 'pl',
      flatKey: 'chatPanel.reticulumSendDelivered',
      val: '[Data] dostarczenia',
      enVal: 'Delivered',
    });
    expectIssue(issues, 'CAT bracket placeholder residue');
  });

  it('flags untranslated reticulumSendDelivered', () => {
    const issues = localeStringQualityIssues({
      locale: 'uk',
      flatKey: 'chatPanel.reticulumSendDelivered',
      val: 'Delivered',
      enVal: 'Delivered',
    });
    expectIssue(
      issues,
      'reticulumSendDelivered" is still identical to English — translate the UI text',
    );
  });
});

describe('protectedBrandIssues', () => {
  it('flags missing Meshtastic brand when English has one', () => {
    const issues = protectedBrandIssues(
      'Connect a local Meshtastic radio to use remote administration.',
      'Подключите местное мештастическое радио.',
    );
    expectIssue(issues, 'Brand "Meshtastic" missing');
  });

  it('passes when Meshtastic brand is preserved', () => {
    expect(
      protectedBrandIssues(
        'Connect a local Meshtastic radio to use remote administration.',
        'Подключите локальное Meshtastic-радио для удалённого администрирования.',
      ),
    ).toEqual([]);
  });

  it('flags missing GPIO brand when English has one', () => {
    const issues = protectedBrandIssues('GPIO pin — encoder A', 'Pin de codificador A');
    expectIssue(issues, 'Brand "GPIO" missing');
  });

  it('flags missing Colorado Mesh multi-word brand', () => {
    const issues = protectedBrandIssues(
      'Colorado Mesh needs WebSocket on port 1883.',
      'Colorado necesita WebSocket en el puerto 1883.',
    );
    expectIssue(issues, 'Brand "Colorado Mesh" missing');
  });

  it('flags missing mesh-client hyphenated product name', () => {
    const issues = protectedBrandIssues(
      'Quit mesh-client completely and reopen it.',
      'Cierre la aplicación por completo y vuelva a abrirla.',
    );
    expectIssue(issues, 'Brand "mesh-client" missing');
  });

  it('flags title-cased Mesh-Client when English uses mesh-client', () => {
    const issues = protectedBrandIssues(
      'Quit mesh-client completely and reopen it.',
      'Beenden Sie den Mesh-Client vollständig.',
    );
    expectIssue(issues, 'Brand "mesh-client" missing');
  });

  it('passes lowercase mesh-client', () => {
    expect(
      protectedBrandIssues(
        'Quit mesh-client completely and reopen it.',
        'Beenden Sie mesh-client vollständig.',
      ),
    ).toEqual([]);
  });
});

describe('protectedProtocolTokenIssues', () => {
  it('flags missing RNS when English has one', () => {
    const issues = protectedProtocolTokenIssues('RNS stack is not ready', 'La pila no está lista');
    expectIssue(issues, 'Protocol token "RNS" missing');
  });

  it('passes when RNS is preserved', () => {
    expect(
      protectedProtocolTokenIssues('RNS stack is not ready', 'La pila RNS no está lista'),
    ).toEqual([]);
  });
});

describe('checkReticulumRuntimeAndRoutingPortIssues', () => {
  it('flags missing RNS on reticulum runtime keys', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: `${RETICULUM_RUNTIME_PREFIX}rnsNotReady`,
      enVal: 'RNS stack is not ready',
      val: 'La pila no está lista',
    });
    expectIssue(issues, 'Protocol token "RNS" missing');
  });
});

describe('sniffer tab and MQTT channel PSK i18n quality', () => {
  it('flags corrupted channelPsksMqttOnlyIndexHint wire literals', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'connectionPanel.channelPsksMqttOnlyIndexHint',
      enVal:
        'Without a radio connected, inbound MQTT messages route to chat tabs by channel name. Use ChannelName@index=base64 so each name maps to the correct slot — for example LongFast@1=AQ== when your public mesh channel is slot 1 (Colorado-mesh style). LongFast without @ maps to slot 0.',
      val: 'LongFast @1=AQ = =',
    });
    expectIssue(issues, 'channelPsksMqttOnlyIndexHint must preserve wire literal');
  });

  it('flags translated filterChipAdvert protocol chip', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'rawPacketLog.filterChipAdvert',
      enVal: 'ADVERT',
      val: 'Publicidad',
    });
    expectIssue(issues, 'must stay verbatim "ADVERT"');
  });

  it('flags commercial advert tooltip wording', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'rawPacketLog.filterChipAdvertTooltip',
      enVal: 'Show only node advertisement (ADVERT) packets',
      val: 'Nur Knoten-Werbepakete anzeigen',
    });
    expectIssue(issues, 'mesh-advert false friend');
  });

  it('flags natural-disaster flood tooltip wording', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'rawPacketLog.filterChipFloodTooltip',
      enVal: 'Show flood-routed packets (FLOOD / T_FLOOD)',
      val: 'Hochwasser-geroutete Pakete anzeigen (FLOOD / T_FLOOD)',
    });
    expectIssue(issues, 'flood-routing false friend');
  });

  it('flags water-flood wording on chatPanel floodScope keys', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'chatPanel.floodScopeOverrideHint',
      enVal: 'Regional flood scope for this message only.',
      val: 'Alcance de inundación regional solo para este mensaje.',
    });
    expectIssue(issues, 'flood-routing false friend');
  });

  it('flags Cap=hat mistranslation on appPanel.capStoredRrcMessages', () => {
    const issues = localeStringQualityIssues({
      locale: 'ru',
      flatKey: 'appPanel.capStoredRrcMessages',
      enVal: 'Cap stored RRC room history, keep newest',
      val: 'Кепка хранит историю комнат RRC, сохраняет самые новые',
    });
    expectIssue(issues, 'Cap false friend');
  });

  it('flags French pièce as RRC room false friend', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'rrc.clearHistoryTitle',
      enVal: 'Clear room history',
      val: "Effacer l'historique de la pièce",
    });
    expectIssue(issues, 'rrc false friend');
  });

  it('flags Nomad countdown "left" translated as direction', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'nomadNetwork.pageLoadingCountdown',
      enVal: 'Loading page… {{time}} left',
      val: 'Cargando página... {{time}} izquierda',
    });
    expectIssue(issues, 'time remaining');
  });

  it('flags zh nodeListPanel.tabAll recipes false friend', () => {
    const issues = localeStringQualityIssues({
      locale: 'zh',
      flatKey: 'nodeListPanel.tabAll',
      enVal: 'All',
      val: '所有食谱',
    });
    expectIssue(issues, 'recipes');
  });

  it('flags anatomy backbone on primary_global', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'connectionPanel.reticulumInterfaces.defaultHubRegion.primary_global',
      enVal: 'Primary & Global Backbone',
      val: 'Colonne vertébrale principale et mondiale',
    });
    expectIssue(issues, 'spine/anatomy');
  });

  it('flags ja spaced I2P token', () => {
    const issues = localeStringQualityIssues({
      locale: 'ja',
      flatKey: 'connectionPanel.reticulumInterfaces.purpose.i2p',
      enVal: 'I2P backbone via a router on this machine.',
      val: 'I 2 P バックボーン',
    });
    expectIssue(issues, 'I2P');
  });

  it('flags Spanish pathMediumPreference leaving English Path', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'networkPanel.reticulumStackSettings.pathMediumPreference',
      enVal: 'Preferred path medium',
      val: 'Medio Path preferido',
    });
    expectIssue(issues, 'English "Path"');
  });
});

describe('i18n accuracy sweep (meaning-gated rules)', () => {
  it('flags TX→Texas on any key whose English has TX', () => {
    const issues = localeStringQualityIssues({
      locale: 'tr',
      flatKey: 'radioPanel.txPowerLabel',
      enVal: 'TX Power',
      val: 'Teksas Gücü',
    });
    expectIssue(issues, 'TX/RX Texas');
  });

  it('passes TX power when the radio abbreviation is kept', () => {
    expect(
      localeStringQualityIssues({
        locale: 'tr',
        flatKey: 'radioPanel.txPowerLabel',
        enVal: 'TX Power',
        val: 'TX gücü',
      }),
    ).toEqual([]);
  });

  it('flags spaced Wi-Fi even when English uses WiFi', () => {
    const issues = localeStringQualityIssues({
      locale: 'ja',
      flatKey: 'connectionPanel.wifiTcp',
      enVal: 'WiFi/TCP (fast)',
      val: 'Wi - Fi/TCP（高速）',
    });
    expectIssue(issues, 'Wi-Fi');
  });

  it('flags spaced I2P on any key when English has I2P', () => {
    const issues = localeStringQualityIssues({
      locale: 'ja',
      flatKey: 'reticulumMap.filter.i2p',
      enVal: 'I2P',
      val: 'I 2 P',
    });
    expectIssue(issues, 'I2P');
  });

  it('flags spaced tcp:// scheme', () => {
    const issues = localeStringQualityIssues({
      locale: 'id',
      flatKey: 'flasher.wifiHint',
      enVal: 'Use tcp://host (port 7633).',
      val: 'Gunakan tcp :// host (port 7633).',
    });
    expectIssue(issues, 'tcp://');
  });

  it('flags hotel-room wording outside roomsPanel when English says room', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'chatPanel.sendErrors.noSavedRoomCredential',
      enVal: 'No saved room password. Log in to the room first.',
      val: 'No se ha guardado la contraseña de la habitación.',
    });
    expectIssue(issues, 'habitación');
  });

  it('flags water-flood wording on floodAdvertScheduleLabel', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'appPanel.floodAdvertScheduleLabel',
      enVal: 'Automatically send a flood advert on a schedule:',
      val: 'Senden Sie automatisch eine Hochwasseranzeige nach einem Zeitplan:',
    });
    expectIssue(issues, 'flood-routing');
  });

  it('does not treat overflowing logs as flood-routing', () => {
    expect(
      localeStringQualityIssues({
        locale: 'es',
        flatKey: 'diagnosticsPanel.reticulum.runtime.autoBeaconTunnelOnly',
        enVal: 'AutoInterface beacon TX is failing. Disable AutoInterface if the logs are flooded.',
        val: 'El TX está fallando. Desactive AutoInterface si los registros están inundados.',
      }),
    ).toEqual([]);
  });

  it('flags commercial advert wording on sendFloodAdvert', () => {
    const issues = localeStringQualityIssues({
      locale: 'ko',
      flatKey: 'nodeListPanel.sendFloodAdvert',
      enVal: 'Send flood advert',
      val: '홍수 광고 보내기',
    });
    expectIssue(issues, 'mesh-advert');
  });

  it('flags backbone anatomy on sibling hub keys', () => {
    const issues = localeStringQualityIssues({
      locale: 'pl',
      flatKey: 'connectionPanel.reticulumInterfaces.defaultHubsLabel',
      enVal: 'Default backbones',
      val: 'Domyślne kręgosłupy',
    });
    expectIssue(issues, 'kręgosłup');
  });

  it('flags translated RoomAdvert via English value, not camelCase leaf', () => {
    const issues = localeStringQualityIssues({
      locale: 'cs',
      flatKey: 'diagnosticsPanel.routingPort.roomAdvert',
      enVal: 'RoomAdvert',
      val: 'Reklama na pokoj',
    });
    expectIssue(issues, 'verbatim');
  });

  it('passes routingPort when the protocol identifier is kept', () => {
    expect(
      localeStringQualityIssues({
        locale: 'cs',
        flatKey: 'diagnosticsPanel.routingPort.roomAdvert',
        enVal: 'RoomAdvert',
        val: 'RoomAdvert',
      }),
    ).toEqual([]);
  });

  it('flags gamesPanel resign employment false friend', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'gamesPanel.resign',
      enVal: 'Resign',
      val: 'Kündigung',
    });
    expectIssue(issues, 'Aufgeben');
  });

  it('flags gamesPanel draw sketch false friend', () => {
    const issues = localeStringQualityIssues({
      locale: 'fr',
      flatKey: 'gamesPanel.ttt.draw',
      enVal: 'Draw.',
      val: 'Dessin.',
    });
    expectIssue(issues, 'Nulle');
  });

  it('flags gamesPanel leftover English cell aria', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'gamesPanel.ttt.cellEmptyAria',
      enVal: 'Cell {{index}}, empty',
      val: 'Cell {{index}}, empty',
    });
    expectIssue(issues, 'identical to English');
  });

  it('flags leftover English rrc.connectFailed', () => {
    const issues = localeStringQualityIssues({
      locale: 'es',
      flatKey: 'rrc.connectFailed',
      enVal: 'Could not connect to RRC hub.',
      val: 'Could not connect to RRC hub.',
    });
    expectIssue(issues, 'connectFailed');
  });

  it('passes fixed gamesPanel resign in German', () => {
    expect(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'gamesPanel.resign',
        enVal: 'Resign',
        val: 'Aufgeben',
      }),
    ).toEqual([]);
  });

  it('flags gamesPanel challenge difficulty false friend', () => {
    const issues = localeStringQualityIssues({
      locale: 'de',
      flatKey: 'gamesPanel.challenge',
      enVal: 'Challenge',
      val: 'Schwierigkeiten',
    });
    expectIssue(issues, 'Herausforderung');
  });

  it('ignores German Schwierigkeiten on unrelated gamesPanel text', () => {
    expect(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'gamesPanel.idleExpiryNotice',
        enVal:
          'Games expire after inactivity and can then only be deleted. Unanswered challenges: 24 hours (all games).',
        val: 'Bei Schwierigkeiten laufen Spiele bei Inaktivität ab und können danach nur noch gelöscht werden.',
      }),
    ).toEqual([]);
  });

  it('flags caret residue on common.emDash', () => {
    const issues = localeStringQualityIssues({
      locale: 'it',
      flatKey: 'common.emDash',
      enVal: '—',
      val: '—^',
    });
    expectIssue(issues, 'common.emDash dash placeholder must equal English "—"');
  });

  it('flags hyphen substitution on signalMeter.noData', () => {
    const issues = localeStringQualityIssues({
      locale: 'uk',
      flatKey: 'signalMeter.noData',
      enVal: '—',
      val: '-',
    });
    expectIssue(issues, 'signalMeter.noData dash placeholder must equal English "—"');
  });

  it('passes dash placeholders that match English', () => {
    expect(
      localeStringQualityIssues({
        locale: 'uk',
        flatKey: 'common.emDash',
        enVal: '—',
        val: '—',
      }),
    ).toEqual([]);
    expect(
      localeStringQualityIssues({
        locale: 'it',
        flatKey: 'roleInfo.placeholderDash',
        enVal: '-',
        val: '-',
      }),
    ).toEqual([]);
  });

  it('does not force translated noData sentences to be a dash', () => {
    const issues = localeStringQualityIssues({
      locale: 'it',
      flatKey: 'channelUtilization.noData',
      enVal: 'No channel utilization data available yet',
      val: 'Non sono ancora disponibili dati sull’utilizzo del canale',
    });
    expect(issues.some((msg) => msg.includes('dash placeholder'))).toBe(false);
  });
});

describe('audit locale guards', () => {
  it('flags glossary junk and unchanged weather conditions', () => {
    expectIssue(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'internetWeather.conditions.mainlyClear',
        enVal: 'Mainly clear',
        val: 'Überwiegend klarweather condition',
      }),
      'glossary artifact',
    );
    expectIssue(
      localeStringQualityIssues({
        locale: 'ko',
        flatKey: 'internetWeather.conditions.clear',
        enVal: 'Clear',
        val: '책임',
      }),
      'false friend',
    );
    expectIssue(
      localeStringQualityIssues({
        locale: 'zh',
        flatKey: 'internetWeather.conditions.snow',
        enVal: 'Snow',
        val: 'Snow',
      }),
      'identical to English',
    );
  });

  it('flags Open-Meteo splitting, PLC, RRC, CAT suffix, and missed-status false friends', () => {
    expectIssue(
      localeStringQualityIssues({
        locale: 'id',
        flatKey: 'internetWeather.enableHint',
        enVal: 'Sends the map area you are viewing to Open-Meteo and RainViewer.',
        val: 'Ke Open - Meteo',
      }),
      'Open-Meteo',
    );
    expect(
      localeStringQualityIssues({
        locale: 'id',
        flatKey: 'weatherFilter.onlinePlaceLookupHint',
        enVal: 'Open-Meteo',
        val: 'Open - Meteo',
      }),
    ).toEqual([]);
    expectIssue(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'diagnosticAlerts.title',
        enVal: 'Diagnostics error',
        val: 'PLC-Diagnosefehler',
      }),
      'PLC-',
    );
    expectIssue(
      localeStringQualityIssues({
        locale: 'ru',
        flatKey: 'scheduledBroadcasts.intro',
        enVal: 'RRC rooms',
        val: 'комнаты СУКП ОР',
      }),
      'RRC',
    );
    expectIssue(
      localeStringQualityIssues({
        locale: 'uk',
        flatKey: 'scheduledBroadcasts.dayOfMonth',
        enVal: 'Day of month',
        val: 'День місяця-04',
      }),
      'CAT suffix',
    );
    expectIssue(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'scheduledBroadcasts.dayOfMonth',
        enVal: 'Day of month',
        val: 'Tag im Monat-04',
      }),
      'CAT suffix',
    );
    expect(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'scheduledBroadcasts.dayOfMonth',
        enVal: 'Day of month',
        val: 'ESP32-01',
      }).some((msg) => msg.includes('CAT suffix')),
    ).toBe(false);
    expectIssue(
      localeStringQualityIssues({
        locale: 'ja',
        flatKey: 'scheduledBroadcasts.status.missed',
        enVal: 'Missed',
        val: '欠席',
      }),
      '欠席',
    );
    expectIssue(
      localeStringQualityIssues({
        locale: 'zh',
        flatKey: 'scheduledBroadcasts.status.missed',
        enVal: 'Missed',
        val: '未抢到',
      }),
      '未抢到',
    );
  });

  it('rejects invalidPreset false friends that only substring-match wire tokens', () => {
    expect(meshcoreCliPresetHasWireToken('Use infra, rooftop, or mobile.', 'infra')).toBe(true);
    expect(meshcoreCliPresetHasWireToken('Use infraestructura, rooftop o mobile.', 'infra')).toBe(
      false,
    );
    expectIssue(
      localeStringQualityIssues({
        locale: 'es',
        flatKey: 'meshcoreCompanionCli.validation.invalidPreset',
        enVal: 'Use infra, rooftop, or mobile.',
        val: 'Use infraestructura, rooftop o mobile.',
      }),
      'wire token "infra"',
    );
  });

  it('requires the audited English-identical keys to be translated', () => {
    expectIssue(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'scheduledBroadcasts.invalidTime',
        enVal: 'Enter a valid time.',
        val: 'Enter a valid time.',
      }),
      'identical to English',
    );
    expect(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'internetWeather.layerRadar',
        enVal: 'Radar',
        val: 'Radar',
      }),
    ).toEqual([]);
  });

  it('flags skipped and missed when they collapse', () => {
    expect(
      scheduledBroadcastStatusCrossKeyIssues(
        {
          'scheduledBroadcasts.status.skipped': 'Пропущено',
          'scheduledBroadcasts.status.missed': 'Пропущено',
        },
        {
          'scheduledBroadcasts.status.skipped': 'Skipped',
          'scheduledBroadcasts.status.missed': 'Missed',
        },
      ).join('\n'),
    ).toContain('status.missed');
  });

  it('flags corrupted flood-advert scope examples, placeholders, and optical false friends', () => {
    expectIssue(
      localeStringQualityIssues({
        locale: 'ru',
        flatKey: 'nodeListPanel.advertFloodScopeCustomPlaceholder',
        enVal: 'no-oslo',
        val: 'без осло',
      }),
      'placeholder must stay literal',
    );
    expectIssue(
      localeStringQualityIssues({
        locale: 'ja',
        flatKey: 'radioPanel.advertFloodScopeInvalidName',
        enVal: 'Enter a valid region name (for example no-oslo or us-co; max 30 bytes, no spaces).',
        val: '有効なリージョン名を入力してください(例: ノー オズロ または s-co。最大 30 バイト、スペースなし)。',
      }),
      'literal region example "no-oslo"',
    );
    expectIssue(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'radioPanel.advertFloodScopeSavedEmpty',
        enVal: 'No saved scopes yet. Apply a custom region name to add one.',
        val: 'Noch keine gespeicherten Zielfernrohre. Wenden Sie einen benutzerdefinierten Regionsnamen an, um einen hinzuzufügen.',
      }),
      'optical instrument',
    );
    expectIssue(
      localeStringQualityIssues({
        locale: 'ko',
        flatKey: 'radioPanel.advertFloodScopeSavedEmpty',
        enVal: 'No saved scopes yet. Apply a custom region name to add one.',
        val: '아직 저장된 범위는 없습니다.Apply a custom region name to add one.',
      }),
      'untranslated English residue',
    );
    expect(
      localeStringQualityIssues({
        locale: 'de',
        flatKey: 'radioPanel.advertFloodScopeSavedEmpty',
        enVal: 'No saved scopes yet. Apply a custom region name to add one.',
        val: 'Noch keine gespeicherten Geltungsbereiche. Wenden Sie einen benutzerdefinierten Regionsnamen an, um einen hinzuzufügen.',
      }),
    ).toEqual([]);
  });
});

describe('localeValueParityIssues (auto-translate gate parity with check:i18n)', () => {
  const base = {
    locale: 'de',
    flatKey: 'a.b',
    enVal: 'Open MeshCore\nnow',
    val: 'MeshCore öffnen\njetzt',
  };

  it('accepts a clean translation', () => {
    expect(localeValueParityIssues(base)).toEqual([]);
  });

  it('flags a brand glued to a stray underscore (the Bergamot residue case)', () => {
    expectIssue(
      localeValueParityIssues({ ...base, val: 'MeshCore_ öffnen\njetzt' }),
      'Brand "MeshCore"',
    );
  });

  it('flags BOM, edge whitespace, and newline-count drift that English lacks', () => {
    expectIssue(localeValueParityIssues({ ...base, val: '\uFEFFMeshCore\njetzt' }), 'BOM');
    expectIssue(
      localeValueParityIssues({ ...base, val: ' MeshCore\njetzt' }),
      'leading whitespace',
    );
    expectIssue(
      localeValueParityIssues({ ...base, val: 'MeshCore\njetzt ' }),
      'trailing whitespace',
    );
    expectIssue(localeValueParityIssues({ ...base, val: 'MeshCore jetzt' }), 'newline count');
  });

  it('flags the brewing-hops false friend and verbatim-key drift', () => {
    expectIssue(
      localeValueParityIssues({ ...base, enVal: 'Hops', val: 'Hopfen', flatKey: 'x.y' }),
      'hops',
    );
    expectIssue(
      localeValueParityIssues({
        ...base,
        flatKey: 'x.floodAdvertButton',
        enVal: 'Flood Advert',
        val: 'Hochwasserwerbung',
      }),
      'verbatim',
    );
  });
});
