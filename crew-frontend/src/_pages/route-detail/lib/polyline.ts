import type { RouteMapPoint } from '../model/map';

const maxEncodedLength = 500_000;
const maxPoints = 100_000;

/** Decode bounded polyline5 geometry without 32-bit overflow or trusting malformed deltas. */
export function decodeRoadPolyline(encoded: string): RouteMapPoint[] | null {
  if (!encoded.length || encoded.length > maxEncodedLength) return null;
  const points: RouteMapPoint[] = [];
  let offset = 0;
  let latitude = 0;
  let longitude = 0;

  function delta(): number | null {
    let value = 0;
    for (let chunk = 0; chunk < 6; chunk += 1) {
      if (offset >= encoded.length) return null;
      const byte = encoded.charCodeAt(offset) - 63;
      offset += 1;
      if (byte < 0 || byte > 63) return null;
      value += (byte % 32) * 2 ** (chunk * 5);
      if (byte < 32) return value % 2 === 1 ? -(value + 1) / 2 : value / 2;
    }
    return null;
  }

  while (offset < encoded.length) {
    if (points.length >= maxPoints) return null;
    const latDelta = delta();
    const lonDelta = delta();
    if (latDelta === null || lonDelta === null) return null;
    latitude += latDelta;
    longitude += lonDelta;
    if (Math.abs(latitude) > 9_000_000 || Math.abs(longitude) > 18_000_000) return null;
    points.push({ latitude: latitude / 100_000, longitude: longitude / 100_000 });
  }
  return points.length >= 2 ? points : null;
}
