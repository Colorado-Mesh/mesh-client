export interface HistogramBucketDef {
  label: string;
  test: (v: number) => boolean;
}

export interface HistogramBar {
  label: string;
  count: number;
}

/** Count values into ordered buckets; each value lands in the first matching bucket. */
export function buildHistogram(values: number[], buckets: HistogramBucketDef[]): HistogramBar[] {
  const counts = new Array<number>(buckets.length).fill(0);
  for (const v of values) {
    for (let i = 0; i < buckets.length; i++) {
      if (buckets[i].test(v)) {
        counts[i]++;
        break;
      }
    }
  }
  return buckets.map((b, i) => ({ label: b.label, count: counts[i] }));
}

export const SNR_HISTOGRAM_BUCKETS: HistogramBucketDef[] = [
  { label: '<-10', test: (v) => v < -10 },
  { label: '-10–-5', test: (v) => v >= -10 && v < -5 },
  { label: '-5–0', test: (v) => v >= -5 && v < 0 },
  { label: '0–5', test: (v) => v >= 0 && v < 5 },
  { label: '5–10', test: (v) => v >= 5 && v < 10 },
  { label: '≥10', test: (v) => v >= 10 },
];

export const RSSI_HISTOGRAM_BUCKETS: HistogramBucketDef[] = [
  { label: '<-120', test: (v) => v < -120 },
  { label: '-120–-110', test: (v) => v >= -120 && v < -110 },
  { label: '-110–-100', test: (v) => v >= -110 && v < -100 },
  { label: '-100–-90', test: (v) => v >= -100 && v < -90 },
  { label: '-90–-80', test: (v) => v >= -90 && v < -80 },
  { label: '≥-80', test: (v) => v >= -80 },
];

export const HOP_HISTOGRAM_BUCKETS: HistogramBucketDef[] = [
  { label: '0', test: (v) => v === 0 },
  { label: '1', test: (v) => v === 1 },
  { label: '2', test: (v) => v === 2 },
  { label: '3', test: (v) => v === 3 },
  { label: '4', test: (v) => v === 4 },
  { label: '5+', test: (v) => v >= 5 },
];

export const BATTERY_HISTOGRAM_BUCKETS: HistogramBucketDef[] = [
  { label: '0–20', test: (v) => v >= 0 && v < 20 },
  { label: '20–40', test: (v) => v >= 20 && v < 40 },
  { label: '40–60', test: (v) => v >= 40 && v < 60 },
  { label: '60–80', test: (v) => v >= 60 && v < 80 },
  { label: '80–100', test: (v) => v >= 80 && v <= 100 },
];
