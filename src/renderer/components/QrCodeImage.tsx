import { encodeQR } from 'qr';
import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

export interface QrCodeImageProps {
  value: string;
  size?: number;
  className?: string;
  /** Accessible label for the QR image. */
  ariaLabel?: string;
}

interface QrRenderResult {
  dataUrl: string | null;
  error: unknown;
}

/**
 * The encoder's SVG has a transparent background; inject an opaque white backdrop right after the
 * opening `<svg …>` tag so the quiet zone stays scannable on dark containers.
 */
function encodeQrSvgDataUrl(value: string): string {
  const svg = encodeQR(value, 'svg', { ecc: 'medium', border: 1 });
  const withBackground = svg.replace(
    /^(<svg\b[^>]*>)/,
    '$1<rect width="100%" height="100%" fill="#ffffff"/>',
  );
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(withBackground)}`;
}

/** Render a QR code as a data-URL image (pure JS; all desktop arches). */
export default function QrCodeImage({ value, size = 180, className, ariaLabel }: QrCodeImageProps) {
  const { t } = useTranslation();
  const result = useMemo<QrRenderResult>(() => {
    if (!value) return { dataUrl: null, error: null };
    try {
      return { dataUrl: encodeQrSvgDataUrl(value), error: null };
    } catch (err: unknown) {
      // catch-no-log-ok logged once by the mcL0506 effect below (not during render)
      return { dataUrl: null, error: err ?? new Error('qr encode failed') };
    }
  }, [value]);

  useEffect(() => {
    if (result.error) console.warn('mcL0506 [QrCodeImage] encode failed', result.error);
  }, [result.error]);

  if (result.error) {
    return (
      <p className="text-xs text-red-400" role="alert">
        {t('qrIngest.encodeFailed')}
      </p>
    );
  }
  if (!result.dataUrl) {
    return (
      <div className="bg-secondary-dark h-[180px] w-[180px] animate-pulse rounded" aria-hidden />
    );
  }
  return (
    <img
      src={result.dataUrl}
      width={size}
      height={size}
      alt={ariaLabel ?? t('qrIngest.qrImageAlt')}
      className={className ?? 'rounded bg-white p-1'}
    />
  );
}
