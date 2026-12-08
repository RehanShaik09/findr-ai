import type { LocationType } from './types';

const BASE32_CHARS = '0123456789bcdefghjkmnpqrstuvwxyz';
const BASE32_MAP = new Map<string, number>(
  BASE32_CHARS.split('').map((ch, idx) => [ch, idx]),
);

const EARTH_RADIUS_METERS = 6_371_000;

/**
 * Configurable search radius presets (initial search settings, not hard limits).
 * - venue: Same building / venue (500 metres)
 * - nearby: Nearby area (2 km)
 * - city: City-wide (10 km)
 */
export const SEARCH_RADII_METERS = {
  venue: 500,
  nearby: 2_000,
  city: 10_000,
} as const;

export type SearchRadiusTier = keyof typeof SEARCH_RADII_METERS;

export const PROGRESSIVE_SEARCH_RADII: readonly number[] = [
  SEARCH_RADII_METERS.venue,
  SEARCH_RADII_METERS.nearby,
  SEARCH_RADII_METERS.city,
] as const;

export const LOCATION_TYPES: readonly LocationType[] = [
  'venue',
  'transit',
  'campus',
  'outdoor',
  'neighborhood',
  'other',
] as const;

export interface Coordinates {
  latitude: number;
  longitude: number;
}

export function isValidCoordinates(
  lat: unknown,
  lng: unknown,
): lat is number {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Encodes WGS84 latitude/longitude into a standard Base32 geohash string.
 * Precision 6 ≈ 1.2km x 0.6km; precision 7 ≈ 153m x 153m.
 */
export function encodeGeohash(
  latitude: number,
  longitude: number,
  precision = 7,
): string {
  if (!isValidCoordinates(latitude, longitude)) {
    throw new Error('Invalid latitude or longitude coordinates.');
  }
  const safePrecision = Math.max(1, Math.min(12, Math.floor(precision)));
  let latMin = -90;
  let latMax = 90;
  let lngMin = -180;
  let lngMax = 180;
  let isEvenBit = true;
  let bit = 0;
  let ch = 0;
  let hash = '';

  while (hash.length < safePrecision) {
    if (isEvenBit) {
      const mid = (lngMin + lngMax) / 2;
      if (longitude >= mid) {
        ch = (ch << 1) | 1;
        lngMin = mid;
      } else {
        ch = ch << 1;
        lngMax = mid;
      }
    } else {
      const mid = (latMin + latMax) / 2;
      if (latitude >= mid) {
        ch = (ch << 1) | 1;
        latMin = mid;
      } else {
        ch = ch << 1;
        latMax = mid;
      }
    }

    isEvenBit = !isEvenBit;
    bit += 1;

    if (bit === 5) {
      hash += BASE32_CHARS[ch];
      bit = 0;
      ch = 0;
    }
  }

  return hash;
}

/**
 * Decodes a Base32 geohash string into its bounding box and center coordinates.
 */
export function decodeGeohash(geohash: string): {
  latitude: number;
  longitude: number;
  bounds: { sw: Coordinates; ne: Coordinates };
} {
  const clean = geohash.trim().toLowerCase();
  if (!clean) {
    throw new Error('Geohash must be a non-empty string.');
  }

  let latMin = -90;
  let latMax = 90;
  let lngMin = -180;
  let lngMax = 180;
  let isEvenBit = true;

  for (const char of clean) {
    const idx = BASE32_MAP.get(char);
    if (idx === undefined) {
      throw new Error(`Invalid geohash character: "${char}"`);
    }
    for (let mask = 16; mask >= 1; mask >>= 1) {
      if (isEvenBit) {
        const mid = (lngMin + lngMax) / 2;
        if ((idx & mask) !== 0) {
          lngMin = mid;
        } else {
          lngMax = mid;
        }
      } else {
        const mid = (latMin + latMax) / 2;
        if ((idx & mask) !== 0) {
          latMin = mid;
        } else {
          latMax = mid;
        }
      }
      isEvenBit = !isEvenBit;
    }
  }

  return {
    latitude: Number(((latMin + latMax) / 2).toFixed(6)),
    longitude: Number(((lngMin + lngMax) / 2).toFixed(6)),
    bounds: {
      sw: { latitude: latMin, longitude: lngMin },
      ne: { latitude: latMax, longitude: lngMax },
    },
  };
}

/**
 * Computes the 8 surrounding geohash cells plus the center cell (9 total) so
 * radius searches never miss candidates across geohash boundaries.
 */
export function getGeohashSearchCells(geohash: string): string[] {
  const clean = geohash.trim().toLowerCase();
  if (!clean) return [];
  const decoded = decodeGeohash(clean);
  const latSpan = decoded.bounds.ne.latitude - decoded.bounds.sw.latitude;
  const lngSpan = decoded.bounds.ne.longitude - decoded.bounds.sw.longitude;
  const precision = clean.length;

  const cells = new Set<string>([clean]);
  for (const dLat of [-1, 0, 1]) {
    for (const dLng of [-1, 0, 1]) {
      const nextLat = Math.max(-89.9999, Math.min(89.9999, decoded.latitude + dLat * latSpan));
      let nextLng = decoded.longitude + dLng * lngSpan;
      if (nextLng > 180) nextLng -= 360;
      if (nextLng < -180) nextLng += 360;
      cells.add(encodeGeohash(nextLat, nextLng, precision));
    }
  }

  return Array.from(cells);
}

/**
 * Selects an appropriate geohash prefix length for Firestore range queries
 * based on the desired search radius in metres.
 */
export function getGeohashPrecisionForRadius(radiusMeters: number): number {
  if (radiusMeters <= 600) return 6; // ~1.2km x 0.6km cells
  if (radiusMeters <= 5_000) return 5; // ~4.9km x 4.9km cells
  if (radiusMeters <= 25_000) return 4; // ~39km x 19.5km cells
  return 3;
}

/**
 * Returns Firestore geohash query prefix bounds (`[start, end]` where end = prefix + '~')
 * covering the center cell and all 8 neighboring cells for the requested radius.
 */
export function getGeohashQueryBounds(
  latitude: number,
  longitude: number,
  radiusMeters: number,
): Array<[string, string]> {
  const precision = getGeohashPrecisionForRadius(radiusMeters);
  const center = encodeGeohash(latitude, longitude, precision);
  const cells = getGeohashSearchCells(center).sort();
  return cells.map((cell) => [cell, `${cell}~`]);
}

/**
 * Calculates great-circle distance in metres between two WGS84 coordinates (Haversine).
 */
export function calculateDistanceMeters(a: Coordinates, b: Coordinates): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h =
    sinDLat * sinDLat +
    Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return Math.round(EARTH_RADIUS_METERS * c);
}

/**
 * Privacy protection: coarsens exact user-selected coordinates to the center of
 * a precision-6 geohash cell (~600m-1.2km area) so exact private coordinates
 * are never exposed to other users in public report or match queries.
 */
export function coarsenCoordinatesForPrivacy(
  latitude: number,
  longitude: number,
): { latitude: number; longitude: number; geohash: string } {
  const geohash = encodeGeohash(latitude, longitude, 6);
  const center = decodeGeohash(geohash);
  return {
    latitude: Number(center.latitude.toFixed(4)),
    longitude: Number(center.longitude.toFixed(4)),
    geohash,
  };
}

/**
 * Formats a distance in metres into a privacy-safe, human-friendly proximity label
 * without ever revealing exact coordinates.
 */
export function formatApproximateDistance(distanceMeters: number): string {
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) {
    return 'Approximate area available';
  }
  if (distanceMeters <= SEARCH_RADII_METERS.venue) {
    return 'Within same venue (~500 m)';
  }
  if (distanceMeters <= SEARCH_RADII_METERS.nearby) {
    return `Nearby area (~${(distanceMeters / 1000).toFixed(1)} km)`;
  }
  if (distanceMeters <= SEARCH_RADII_METERS.city) {
    return `Same city area (~${Math.round(distanceMeters / 1000)} km)`;
  }
  return `Regional area (~${Math.round(distanceMeters / 1000)} km)`;
}

/**
 * Checks whether a candidate coordinate pair is within the given search radius.
 */
export function isWithinRadiusMeters(
  origin: Coordinates,
  candidate: Coordinates,
  radiusMeters: number,
): { within: boolean; distanceMeters: number } {
  const distanceMeters = calculateDistanceMeters(origin, candidate);
  return {
    within: distanceMeters <= radiusMeters,
    distanceMeters,
  };
}
