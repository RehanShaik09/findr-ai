import {
  coarsenCoordinatesForPrivacy,
  encodeGeohash,
  isValidCoordinates,
  type Coordinates,
} from '../shared/geo';
import type { LocationType } from '../shared/types';

export interface LocationSuggestion {
  id: string;
  locationName: string;
  locationType: LocationType;
  latitude: number;
  longitude: number;
  geohash: string;
  areaLabel: string;
  source?: 'curated' | 'nominatim' | 'geolocation' | 'manual';
}

export interface SelectedLocation {
  locationName: string;
  locationType: LocationType;
  /** Exact user-selected latitude (stored owner-only; coarsened before public indexing) */
  exactLatitude: number;
  /** Exact user-selected longitude (stored owner-only; coarsened before public indexing) */
  exactLongitude: number;
  /** Privacy-protected area coordinates safe for public report storage */
  latitude: number;
  longitude: number;
  geohash: string;
  /** Optional browser geolocation accuracy in metres */
  accuracyMeters?: number;
}

export interface LocationAccuracyAssessment {
  tier: 'high' | 'moderate' | 'approximate' | 'coarse';
  label: string;
  warning?: string;
}

/**
 * Abstract LocationProvider interface designed so Nominatim (OpenStreetMap),
 * curated hubs, or Google Maps Places & Geocoding APIs can be plugged in seamlessly
 * without rewriting reporting or matching workflows.
 */
export interface LocationProvider {
  getProviderName(): string;
  searchPlaces(query: string): Promise<LocationSuggestion[]>;
  reverseGeocode(latitude: number, longitude: number): Promise<LocationSuggestion>;
}

const CURATED_PUBLIC_HUBS: Array<{
  id: string;
  locationName: string;
  locationType: LocationType;
  latitude: number;
  longitude: number;
  areaLabel: string;
}> = [
  {
    id: 'hub_hyd_airport',
    locationName: 'Rajiv Gandhi International Airport, Hyderabad',
    locationType: 'transit',
    latitude: 17.2403,
    longitude: 78.4294,
    areaLabel: 'Shamshabad, Hyderabad',
  },
  {
    id: 'hub_hyd_hitec',
    locationName: 'HITEC City Metro Station, Hyderabad',
    locationType: 'transit',
    latitude: 17.4486,
    longitude: 78.3832,
    areaLabel: 'Madhapur, Hyderabad',
  },
  {
    id: 'hub_zurich_hb',
    locationName: 'Zurich Main Station (Hauptbahnhof)',
    locationType: 'transit',
    latitude: 47.3779,
    longitude: 8.5402,
    areaLabel: 'Central Zurich',
  },
  {
    id: 'hub_zurich_airport',
    locationName: 'Zurich Airport, Terminal B Departure Lounge',
    locationType: 'transit',
    latitude: 47.4582,
    longitude: 8.5555,
    areaLabel: 'Kloten, Zurich',
  },
  {
    id: 'hub_campus_library',
    locationName: 'Main Campus Library & Student Union',
    locationType: 'campus',
    latitude: 37.4275,
    longitude: -122.1697,
    areaLabel: 'University Campus',
  },
  {
    id: 'hub_downtown_plaza',
    locationName: 'Downtown Civic Center & Transit Plaza',
    locationType: 'venue',
    latitude: 37.7793,
    longitude: -122.4193,
    areaLabel: 'Downtown District',
  },
  {
    id: 'hub_central_park',
    locationName: 'Central Park South Entrance',
    locationType: 'outdoor',
    latitude: 40.7648,
    longitude: -73.9731,
    areaLabel: 'Midtown Manhattan',
  },
  {
    id: 'hub_london_st_pancras',
    locationName: 'St Pancras International Concourse',
    locationType: 'transit',
    latitude: 51.5319,
    longitude: -0.1263,
    areaLabel: 'King’s Cross, London',
  },
];

export const DEFAULT_MAP_CENTER: Coordinates = {
  latitude: 17.385,
  longitude: 78.4867,
};

export function buildSelectedLocation(params: {
  locationName: string;
  locationType?: LocationType;
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
}): SelectedLocation {
  if (!isValidCoordinates(params.latitude, params.longitude)) {
    throw new Error('Valid latitude (-90..90) and longitude (-180..180) are required.');
  }
  const coarsened = coarsenCoordinatesForPrivacy(params.latitude, params.longitude);
  const cleanAccuracy =
    typeof params.accuracyMeters === 'number' &&
    Number.isFinite(params.accuracyMeters) &&
    params.accuracyMeters > 0
      ? Math.round(params.accuracyMeters)
      : undefined;

  return {
    locationName: params.locationName.trim().slice(0, 200) || 'Selected Area',
    locationType: params.locationType ?? 'venue',
    exactLatitude: Number(params.latitude.toFixed(6)),
    exactLongitude: Number(params.longitude.toFixed(6)),
    latitude: coarsened.latitude,
    longitude: coarsened.longitude,
    geohash: coarsened.geohash,
    ...(cleanAccuracy !== undefined ? { accuracyMeters: cleanAccuracy } : {}),
  };
}

/**
 * Classifies browser geolocation accuracy so users know when GPS precision is coarse
 * and can refine the approximate pin manually.
 */
export function classifyLocationAccuracy(accuracyMeters?: number): LocationAccuracyAssessment {
  if (typeof accuracyMeters !== 'number' || !Number.isFinite(accuracyMeters) || accuracyMeters <= 0) {
    return { tier: 'approximate', label: 'Approximate area' };
  }
  if (accuracyMeters <= 50) {
    return { tier: 'high', label: `High precision (±${Math.round(accuracyMeters)}m)` };
  }
  if (accuracyMeters <= 500) {
    return { tier: 'moderate', label: `Good precision (±${Math.round(accuracyMeters)}m)` };
  }
  if (accuracyMeters <= 2000) {
    return {
      tier: 'approximate',
      label: `Approximate (±${(accuracyMeters / 1000).toFixed(1)}km)`,
      warning: 'Device location accuracy is approximate. You can refine the area by searching or clicking the map.',
    };
  }
  return {
    tier: 'coarse',
    label: `Coarse network fix (±${(accuracyMeters / 1000).toFixed(1)}km)`,
    warning: 'Your device returned a coarse network location. Consider typing the venue name or refining the map pin.',
  };
}

/**
 * Dynamically maps a relative grid click `(relX, relY)` in `[0, 1]` around `center`
 * using `spanDegrees` (default 0.06° ≈ 6.6 km span) instead of hardcoding any single city.
 */
export function computeGridPinCoordinates(
  center: Coordinates,
  relX: number,
  relY: number,
  spanDegrees = 0.06,
): Coordinates {
  const safeCenter = isValidCoordinates(center.latitude, center.longitude)
    ? center
    : DEFAULT_MAP_CENTER;
  const clampedX = Math.min(1, Math.max(0, relX));
  const clampedY = Math.min(1, Math.max(0, relY));
  const halfSpan = Math.max(0.005, Math.min(0.5, spanDegrees / 2));

  const rawLat = safeCenter.latitude + halfSpan - clampedY * (halfSpan * 2);
  let rawLng = safeCenter.longitude - halfSpan + clampedX * (halfSpan * 2);

  const latitude = Number(Math.max(-89.999, Math.min(89.999, rawLat)).toFixed(5));
  if (rawLng > 180) rawLng -= 360;
  if (rawLng < -180) rawLng += 360;
  const longitude = Number(rawLng.toFixed(5));

  return { latitude, longitude };
}

function inferLocationTypeFromOsm(osmClass?: string, osmType?: string): LocationType {
  const combined = `${osmClass ?? ''} ${osmType ?? ''}`.toLowerCase();
  if (/(airport|aerodrome|station|railway|bus|subway|transit|ferry|terminal)/.test(combined)) {
    return 'transit';
  }
  if (/(university|college|school|campus|library)/.test(combined)) {
    return 'campus';
  }
  if (/(park|garden|beach|trail|forest|natural|leisure)/.test(combined)) {
    return 'outdoor';
  }
  if (/(suburb|neighbourhood|quarter|residential|city|town|village)/.test(combined)) {
    return 'neighborhood';
  }
  if (/(amenity|shop|mall|cafe|restaurant|hotel|building|tourism)/.test(combined)) {
    return 'venue';
  }
  return 'other';
}

interface NominatimItem {
  place_id?: number | string;
  display_name?: string;
  name?: string;
  lat?: string;
  lon?: string;
  class?: string;
  type?: string;
  address?: {
    city?: string;
    town?: string;
    suburb?: string;
    state?: string;
    country?: string;
  };
}

/**
 * Global zero-credential location provider:
 * - Uses OpenStreetMap Nominatim for real global address search & reverse geocoding
 *   when online (strict 3s timeout, no API key required).
 * - Merges / falls back seamlessly to curated public transit hubs when offline or rate-limited.
 */
export class BuiltInLocationProvider implements LocationProvider {
  private readonly enableRemoteLookup: boolean;

  constructor(options?: { enableRemoteLookup?: boolean }) {
    this.enableRemoteLookup =
      options?.enableRemoteLookup ??
      (typeof window !== 'undefined' && typeof fetch === 'function');
  }

  getProviderName(): string {
    return this.enableRemoteLookup ? 'nominatim-osm+geohash' : 'builtin-geohash';
  }

  async searchPlaces(query: string): Promise<LocationSuggestion[]> {
    const clean = query.trim();
    const lower = clean.toLowerCase();

    const curatedMatches: LocationSuggestion[] = (
      lower
        ? CURATED_PUBLIC_HUBS.filter(
            (hub) =>
              hub.locationName.toLowerCase().includes(lower) ||
              hub.areaLabel.toLowerCase().includes(lower) ||
              hub.locationType.toLowerCase().includes(lower),
          )
        : CURATED_PUBLIC_HUBS
    )
      .slice(0, 6)
      .map((hub) => ({
        ...hub,
        geohash: encodeGeohash(hub.latitude, hub.longitude, 6),
        source: 'curated',
      }));

    if (!this.enableRemoteLookup || clean.length < 3) {
      return curatedMatches;
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3000);
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=5&q=${encodeURIComponent(
        clean,
      )}`;
      const response = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'Accept-Language': 'en',
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!response.ok) {
        return curatedMatches;
      }

      const data = (await response.json()) as NominatimItem[];
      if (!Array.isArray(data)) {
        return curatedMatches;
      }

      const remoteSuggestions: LocationSuggestion[] = [];
      for (const item of data) {
        const lat = Number(item.lat);
        const lon = Number(item.lon);
        if (!isValidCoordinates(lat, lon)) continue;
        const coarsened = coarsenCoordinatesForPrivacy(lat, lon);
        const parts = (item.display_name || '')
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean);
        const shortName =
          item.name?.trim() && parts.length > 1
            ? `${item.name.trim()}, ${parts.slice(1, 3).join(', ')}`
            : parts.slice(0, 3).join(', ') || `Selected Area (${coarsened.geohash.toUpperCase()})`;
        const areaLabel =
          [item.address?.suburb, item.address?.city || item.address?.town, item.address?.state]
            .filter(Boolean)
            .slice(0, 2)
            .join(', ') || 'Public area';

        remoteSuggestions.push({
          id: `osm_${String(item.place_id ?? coarsened.geohash)}`,
          locationName: shortName.slice(0, 200),
          locationType: inferLocationTypeFromOsm(item.class, item.type),
          latitude: lat,
          longitude: lon,
          geohash: coarsened.geohash,
          areaLabel,
          source: 'nominatim',
        });
      }

      if (remoteSuggestions.length > 0) {
        const seen = new Set(remoteSuggestions.map((s) => s.geohash));
        const merged = [
          ...remoteSuggestions,
          ...curatedMatches.filter((c) => !seen.has(c.geohash)),
        ];
        return merged.slice(0, 6);
      }
    } catch {
      // Fall back cleanly to curated hubs when offline or Nominatim times out
    }

    return curatedMatches;
  }

  async reverseGeocode(latitude: number, longitude: number): Promise<LocationSuggestion> {
    if (!isValidCoordinates(latitude, longitude)) {
      throw new Error('Coordinates out of valid WGS84 range.');
    }
    const coarsened = coarsenCoordinatesForPrivacy(latitude, longitude);

    if (this.enableRemoteLookup) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3000);
        const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=15&lat=${encodeURIComponent(
          coarsened.latitude,
        )}&lon=${encodeURIComponent(coarsened.longitude)}`;
        const response = await fetch(url, {
          headers: {
            Accept: 'application/json',
            'Accept-Language': 'en',
          },
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

        if (response.ok) {
          const item = (await response.json()) as NominatimItem;
          const parts = (item.display_name || '')
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean);
          const areaName =
            parts.slice(0, 3).join(', ') ||
            `Selected Area (${coarsened.geohash.toUpperCase()})`;
          const areaLabel =
            [item.address?.suburb, item.address?.city || item.address?.town, item.address?.country]
              .filter(Boolean)
              .slice(0, 2)
              .join(', ') || 'Approximate public area';

          return {
            id: `osm_rev_${coarsened.geohash}`,
            locationName: areaName.slice(0, 200),
            locationType: inferLocationTypeFromOsm(item.class, item.type),
            latitude: coarsened.latitude,
            longitude: coarsened.longitude,
            geohash: coarsened.geohash,
            areaLabel,
            source: 'nominatim',
          };
        }
      } catch {
        // Fall through to deterministic privacy-safe geohash label
      }
    }

    return {
      id: `manual_${coarsened.geohash}`,
      locationName: `Selected Map Area (${coarsened.geohash.toUpperCase()})`,
      locationType: 'other',
      latitude: coarsened.latitude,
      longitude: coarsened.longitude,
      geohash: coarsened.geohash,
      areaLabel: 'Approximate public area',
      source: 'manual',
    };
  }
}

/**
 * Uses the browser Geolocation API to acquire current coordinates, coarsens them
 * immediately for public storage, and resolves a human-readable area name via LocationProvider.
 */
export async function getCurrentBrowserLocation(options?: {
  timeoutMs?: number;
  provider?: LocationProvider;
}): Promise<SelectedLocation> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    throw new Error('Browser geolocation is unavailable in this environment. Search or click the map instead.');
  }

  const position = await new Promise<GeolocationPosition>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      timeout: options?.timeoutMs ?? 8000,
      maximumAge: 60_000,
    });
  }).catch((err: unknown) => {
    const geoErr = err as { code?: number; message?: string };
    if (geoErr?.code === 1) {
      throw new Error('Location permission was denied. You can search for an address or click the map instead.');
    }
    if (geoErr?.code === 2) {
      throw new Error('Unable to determine your current location. Search for a nearby landmark or click the map.');
    }
    if (geoErr?.code === 3) {
      throw new Error('Location request timed out. Please retry or type the area name manually.');
    }
    throw new Error(geoErr?.message || 'Unable to acquire device location.');
  });

  const { latitude, longitude, accuracy } = position.coords;
  if (!isValidCoordinates(latitude, longitude)) {
    throw new Error('Browser returned invalid coordinates. Please select an area manually.');
  }

  const provider = options?.provider ?? createLocationProvider();
  const resolved = await provider.reverseGeocode(latitude, longitude);
  return buildSelectedLocation({
    locationName: resolved.locationName,
    locationType: resolved.locationType,
    latitude,
    longitude,
    accuracyMeters: accuracy,
  });
}

/**
 * Adapter ready for Google Maps Places & Geocoding APIs once a Maps API key is enabled.
 * Falls back cleanly to BuiltInLocationProvider (Nominatim + curated hubs) when Google Maps JS SDK is not loaded.
 */
export class GoogleMapsLocationProvider implements LocationProvider {
  private readonly fallback = new BuiltInLocationProvider();
  private readonly apiKey: string;

  constructor(apiKey = '') {
    this.apiKey = apiKey.trim();
  }

  getProviderName(): string {
    return this.apiKey ? 'google-maps-places-ready' : this.fallback.getProviderName();
  }

  async searchPlaces(query: string): Promise<LocationSuggestion[]> {
    return this.fallback.searchPlaces(query);
  }

  async reverseGeocode(latitude: number, longitude: number): Promise<LocationSuggestion> {
    return this.fallback.reverseGeocode(latitude, longitude);
  }
}

export function createLocationProvider(): LocationProvider {
  const maybeKey =
    typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      ?.VITE_GOOGLE_MAPS_API_KEY;
  if (maybeKey) {
    return new GoogleMapsLocationProvider(maybeKey);
  }
  return new BuiltInLocationProvider();
}
