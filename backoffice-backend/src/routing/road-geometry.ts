import type { RoutePointCoordinates } from './contracts';

/** Bounded polyline5 decoding at the provider boundary. */
export function decodeRoadPolyline(encoded: string): RoutePointCoordinates[] {
  if (!encoded.length || encoded.length > 500_000) throw new Error('Invalid road geometry');
  const points: RoutePointCoordinates[] = [];
  let position = 0;
  let latitude = 0;
  let longitude = 0;
  function component() {
    let value = 0;
    let multiplier = 1;
    for (let count = 0; count < 7; count++) {
      if (position >= encoded.length) throw new Error('Truncated road geometry');
      const byte = encoded.charCodeAt(position++) - 63;
      if (byte < 0 || byte > 63) throw new Error('Invalid road geometry');
      value += (byte % 32) * multiplier;
      if (byte < 32) return value % 2 ? -(value + 1) / 2 : value / 2;
      multiplier *= 32;
    }
    throw new Error('Invalid road geometry component');
  }
  while (position < encoded.length) {
    latitude += component(); longitude += component();
    const point = { latitude: latitude / 100_000, longitude: longitude / 100_000 };
    if (Math.abs(point.latitude) > 90 || Math.abs(point.longitude) > 180 || points.length >= 100_000) throw new Error('Invalid road geometry bounds');
    points.push(point);
  }
  return points;
}

export function encodeRoadPolyline(points: readonly RoutePointCoordinates[]): string {
  let latitude = 0;
  let longitude = 0;
  function component(delta: number) {
    let value = delta < 0 ? -delta * 2 - 1 : delta * 2;
    let result = '';
    while (value >= 32) { result += String.fromCharCode((value % 32) + 95); value = Math.floor(value / 32); }
    return result + String.fromCharCode(value + 63);
  }
  return points.map((point) => {
    const nextLatitude = Math.round(point.latitude * 100_000);
    const nextLongitude = Math.round(point.longitude * 100_000);
    const value = component(nextLatitude - latitude) + component(nextLongitude - longitude);
    latitude = nextLatitude; longitude = nextLongitude;
    return value;
  }).join('');
}
