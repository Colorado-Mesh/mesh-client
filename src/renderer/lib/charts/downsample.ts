/**
 * Keep at most `maxPoints` samples by uniform stride. Always keeps the first and last
 * point when the series is longer than the cap.
 */
export function downsample<T>(points: readonly T[], maxPoints: number): T[] {
  if (maxPoints < 2) return points.length === 0 ? [] : [points[points.length - 1]];
  if (points.length <= maxPoints) return points.slice();
  const out: T[] = [];
  const last = points.length - 1;
  for (let i = 0; i < maxPoints - 1; i++) {
    const idx = Math.round((i * last) / (maxPoints - 1));
    out.push(points[idx]);
  }
  out.push(points[last]);
  return out;
}
