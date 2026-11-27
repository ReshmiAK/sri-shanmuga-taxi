import { useEffect, useRef, useState } from 'react';
import { api } from './api';

// Road route between two points: { points: [[lat, lng], ...], distanceKm, durationMin } or null.
// Pass null for `from` or `to` to clear it. Refetches only when an end moves more than ~150 m,
// so a driver's GPS ticks do not hammer the routing server.
const moved = (a, b) => !a || !b || Math.abs(a.lat - b.lat) + Math.abs(a.lng - b.lng) > 0.0015;

export function useRoutePath(from, to) {
  const [path, setPath] = useState(null);
  const last = useRef({ from: null, to: null });

  const fromLat = from?.lat;
  const fromLng = from?.lng;
  const toLat = to?.lat;
  const toLng = to?.lng;
  const active = fromLat != null && fromLng != null && toLat != null && toLng != null;

  useEffect(() => {
    if (!active) {
      last.current = { from: null, to: null };
      setPath(null);
      return undefined;
    }
    const f = { lat: fromLat, lng: fromLng };
    const t = { lat: toLat, lng: toLng };
    if (!moved(last.current.from, f) && !moved(last.current.to, t)) return undefined;
    let live = true;
    const id = setTimeout(async () => {
      try {
        const r = await api.get(`/places/route?fromLat=${f.lat}&fromLng=${f.lng}&toLat=${t.lat}&toLng=${t.lng}`);
        if (!live) return;
        last.current = { from: f, to: t };
        setPath(r);
      } catch {
        // The map still works without the line.
      }
    }, 400);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [active, fromLat, fromLng, toLat, toLng]);

  return path;
}
