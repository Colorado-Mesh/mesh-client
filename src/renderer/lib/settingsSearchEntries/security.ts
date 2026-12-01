import type {
  SettingSearchEntry,
  SettingsSearchContext,
  SettingsSearchSurface,
} from '../settingsSearch';

// SecurityPanel renders DM keys for Meshtastic/MeshCore and MeshCore sign/export/import crypto only.
const hasMeshtasticAdmin = (ctx: SettingsSearchContext) => ctx.capabilities.hasRemoteAdmin;
const hasCompanionCrypto = (ctx: SettingsSearchContext) =>
  ctx.capabilities.hasCryptoOperations && !ctx.capabilities.hasRemoteAdmin;

const DM_KEYS = 'securityPanel.sectionDmKeys';
const CRYPTO = 'securityPanel.sectionMeshcoreCrypto';

const securityEntries: readonly SettingSearchEntry[] = [
  {
    id: 'security.dmKeys.publicKey',
    slot: 'Security',
    labelKey: 'securityPanel.publicKeyLabel',
    sectionKey: DM_KEYS,
    keywords: ['public key', 'pki', 'copy', 'identity'],
  },
  {
    id: 'security.dmKeys.privateKey',
    slot: 'Security',
    labelKey: 'securityPanel.privateKeyLabel',
    sectionKey: DM_KEYS,
    keywords: ['private key', 'pki', 'secret'],
    visible: hasMeshtasticAdmin,
  },
  {
    id: 'security.dmKeys.regenerateKeys',
    slot: 'Security',
    labelKey: 'securityPanel.regenerateKeys',
    sectionKey: DM_KEYS,
    keywords: ['new keys', 'rotate', 'reset keys', 'pki'],
    visible: hasMeshtasticAdmin,
  },
  {
    id: 'security.crypto.signData',
    slot: 'Security',
    labelKey: 'securityPanel.signDataLabel',
    sectionKey: CRYPTO,
    keywords: ['sign', 'signature', 'verify'],
    visible: hasCompanionCrypto,
  },
  {
    id: 'security.crypto.exportPrivateKey',
    slot: 'Security',
    labelKey: 'securityPanel.exportPrivateKeyButton',
    sectionKey: CRYPTO,
    keywords: ['private key', 'export', 'backup'],
    visible: hasCompanionCrypto,
  },
  {
    id: 'security.crypto.importPrivateKey',
    slot: 'Security',
    labelKey: 'securityPanel.importPrivateKeyLabel',
    sectionKey: CRYPTO,
    keywords: ['private key', 'import', 'restore'],
    visible: hasCompanionCrypto,
  },
];

export const securitySurface: SettingsSearchSurface = {
  entries: securityEntries,
  files: [{ path: 'src/renderer/components/SecurityPanel.tsx', sweepAllKeys: true }],
  exempt: {
    'securityPanel.*Desc': 'description text; its control is indexed',
    'securityPanel.*Hint': 'help text under an indexed row',
    'securityPanel.*Placeholder': 'placeholder of an indexed field',
    'securityPanel.*Warning': 'warning text, not a control',
    'securityPanel.*Confirm': 'confirmation dialog copy for an indexed action',
    'securityPanel.*Failed*': 'error toast, not a control',
    'securityPanel.failed': 'error toast, not a control',
    'securityPanel.*Base64Label': 'caption of a result shown after an indexed crypto action',
    'securityPanel.*ingPrivateKey': 'busy label of an indexed private key button',
    'securityPanel.signing': 'busy label of the indexed sign data button',
    'securityPanel.regeneratingKeys': 'busy label of the indexed regenerate keys button',
    'securityPanel.signDataButton': 'button of the indexed sign data row',
    'securityPanel.importPrivateKeyButton': 'button of the indexed import private key row',
    'securityPanel.copyPublicKey': 'copy button of the indexed public key row',
    'securityPanel.connectToManage': 'status text when disconnected',
    'securityPanel.dataSigned': 'success toast, not a control',
    'securityPanel.signNoResult': 'error toast, not a control',
    'securityPanel.exportNoKey': 'error toast, not a control',
    'securityPanel.keyRegenRequested': 'success toast, not a control',
    'securityPanel.privateKeyExported': 'success toast, not a control',
    'securityPanel.privateKeyImported': 'success toast, not a control',
    'securityPanel.publicKeyCopied': 'success toast, not a control',
    'configureNode.loading': 'remote config loading status',
  },
};
