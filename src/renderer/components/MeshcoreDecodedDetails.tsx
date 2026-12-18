import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getMeshcoreChannelSecretsByIndex } from '../lib/meshcore/heardRepeatTracker';
import {
  decodeMeshcorePacketDetails,
  type MeshcoreDecodedPacketDetails,
} from '../lib/meshcore/meshcorePacketDecoder';

function hexToPreview(hex: string): string {
  const bytes: number[] = [];
  for (let i = 0; i + 1 < hex.length; i += 2) {
    const byte = Number.parseInt(hex.slice(i, i + 2), 16);
    if (Number.isFinite(byte)) bytes.push(byte);
  }
  let out = '';
  for (const byte of bytes) {
    out += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '.';
  }
  return out;
}

/** Async lazy-decoder detail block for one expanded MeshCore Sniffer row. */
export function MeshcoreDecodedDetails({ raw }: { raw: Uint8Array }) {
  const { t } = useTranslation();
  const [result, setResult] = useState<{
    raw: Uint8Array;
    details: MeshcoreDecodedPacketDetails | null;
    failed: boolean;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const secrets = Array.from(getMeshcoreChannelSecretsByIndex().values());
    void decodeMeshcorePacketDetails(raw, secrets)
      .then((decoded) => {
        if (!cancelled) setResult({ raw, details: decoded, failed: false });
      })
      .catch(() => {
        if (!cancelled) setResult({ raw, details: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [raw]);

  const current = result?.raw === raw ? result : null;
  if (current?.failed) {
    return <p className="text-muted/90">{t('rawPacketLog.decodedUnavailable')}</p>;
  }
  const details = current?.details ?? null;
  if (!details) return null;

  return (
    <>
      {details.errors.length > 0 && (
        <p className="text-orange-300">
          <span className="text-muted">{t('rawPacketLog.decodedErrors')}:</span>{' '}
          {details.errors.join('; ')}
        </p>
      )}
      {details.groupData && (
        <>
          <p>
            <span className="text-muted">{t('rawPacketLog.decodedGroupData')}:</span>{' '}
            {`channel=${details.groupData.channelHash} mac=${details.groupData.cipherMac} ct=${details.groupData.ciphertextLength}`}
          </p>
          {details.groupData.decrypted ? (
            <p>
              <span className="text-muted">{t('rawPacketLog.decodedGroupPayload')}:</span>{' '}
              {`type=0x${details.groupData.decrypted.dataType.toString(16).padStart(4, '0')} len=${details.groupData.decrypted.dataLength} data=${details.groupData.decrypted.dataHex} ascii="${hexToPreview(details.groupData.decrypted.dataHex)}"`}
            </p>
          ) : (
            <p className="text-muted/90">{t('rawPacketLog.decodedGroupLocked')}</p>
          )}
        </>
      )}
      {details.multipart && (
        <p>
          <span className="text-muted">{t('rawPacketLog.decodedMultipart')}:</span>{' '}
          {`remaining=${details.multipart.remaining} partType=${details.multipart.partType} partData=${details.multipart.partData}${
            details.multipart.decodedPartChecksum != null
              ? ` ack=${details.multipart.decodedPartChecksum}`
              : ''
          }`}
        </p>
      )}
      {details.path && (
        <p>
          <span className="text-muted">{t('rawPacketLog.decodedPath')}:</span>{' '}
          {`dest=${details.path.destinationHash} src=${details.path.sourceHash} mac=${details.path.cipherMac} ctLen=${details.path.ciphertextLength}`}
        </p>
      )}
      {details.advert && (
        <p>
          <span className="text-muted">{t('rawPacketLog.decodedAdvertSignature')}:</span>{' '}
          {details.advert.signatureValid === true
            ? t('rawPacketLog.decodedAdvertVerified')
            : details.advert.signatureValid === false
              ? t('rawPacketLog.decodedAdvertInvalid')
              : t('rawPacketLog.decodedAdvertUnknown')}
          {details.advert.signatureError ? ` (${details.advert.signatureError})` : ''}
        </p>
      )}
      {details.segments.length > 0 && (
        <div>
          <p className="text-muted">{t('rawPacketLog.decodedSegments')}:</p>
          <ul className="ml-3 list-disc space-y-0.5">
            {details.segments.map((segment, index) => (
              <li key={`${segment.name}-${segment.startByte}-${index}`}>
                {`${segment.name} [${segment.startByte}-${segment.endByte}] ${segment.value}`}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
