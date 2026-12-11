/**
 * Maps provider (Step 5) — Google Maps JavaScript API, env-driven.
 *
 * The key comes from VITE_GOOGLE_MAPS_API_KEY (see web/.env.example).
 * With no key, `loadGoogleMaps()` resolves false immediately and the
 * caller keeps the existing CSS placeholder — no script is loaded, no
 * request is made to Google, and nothing in the UI breaks. With a key,
 * the script is loaded once and `initClinicMap` renders a real map with
 * the clinic pin and its geofence circle.
 *
 * Billing: Google Maps JS API is a paid, pay-as-you-go service (with a
 * monthly free credit). The key must be restricted in Google Cloud
 * Console (HTTP referrer + Maps JavaScript API only) — see
 * STEP5-REPORT.md. Never commit a real key; it lives in web/.env only.
 */

export function googleMapsApiKey(): string | undefined {
  const key = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;
  return key && key.trim() !== '' ? key.trim() : undefined;
}

let loadPromise: Promise<boolean> | null = null;

export function loadGoogleMaps(): Promise<boolean> {
  const key = googleMapsApiKey();
  if (!key) return Promise.resolve(false);
  const w = window as unknown as { google?: { maps?: unknown } };
  if (w.google?.maps) return Promise.resolve(true);
  if (loadPromise) return loadPromise;
  loadPromise = new Promise<boolean>((resolve) => {
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly`;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
    window.setTimeout(() => resolve(false), 10000);
  });
  return loadPromise;
}

export interface ClinicPin {
  lat: number;
  lng: number;
  name: string;
  radiusM: number;
}

/** Render a live map into `el` for a clinic pin. Returns false when the
 *  Maps library is not loaded (caller keeps the placeholder). */
export function initClinicMap(el: HTMLElement, clinic: ClinicPin): boolean {
  const g = (window as unknown as { google?: any }).google; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!g?.maps) return false;
  const center = { lat: clinic.lat, lng: clinic.lng };
  const map = new g.maps.Map(el, { center, zoom: 17, mapTypeControl: false, streetViewControl: false });
  new g.maps.Marker({ position: center, map, title: clinic.name });
  new g.maps.Circle({
    map,
    center,
    radius: clinic.radiusM,
    strokeColor: '#0D9488',
    strokeOpacity: 0.9,
    strokeWeight: 2,
    strokeDashArray: [6, 4],
    fillColor: '#0D9488',
    fillOpacity: 0.08,
  });
  return true;
}
