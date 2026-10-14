import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Vibration } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { io } from 'socket.io-client';
import { API_URL } from './config';
import { api, setToken, setUnauthorizedHandler } from './api';
import { STRINGS } from './i18n';
import { registerPush, unregisterPush, watchPush } from './push';
import { stopTracking } from './tracking';

const Ctx = createContext(null);
export const useSession = () => useContext(Ctx);

const LIVE = ['requested', 'assigned', 'arrived', 'started'];
const MISSED_WINDOW_MS = 6 * 60 * 60 * 1000;

export function SessionProvider({ children }) {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState(null);
  const [lang, setLangState] = useState('en');
  const [ride, setRide] = useState(null); // the ride being shown (live, or just finished)
  const [offer, setOffer] = useState(null); // driver only
  const [driverPos, setDriverPos] = useState(null); // customer only
  const [repeatDrop, setRepeatDrop] = useState(null); // customer: a past trip's drop to book again
  const socketRef = useRef(null);
  const roleRef = useRef(null);
  roleRef.current = user?.role;

  const t = useCallback((k) => STRINGS[lang][k] ?? STRINGS.en[k] ?? k, [lang]);

  const setLang = useCallback(async (l) => {
    setLangState(l);
    await SecureStore.setItemAsync('lang', l).catch(() => {});
    if (api) api.patch('/me', { language: l }).catch(() => {});
  }, []);

  const refreshRide = useCallback(async () => {
    try {
      const r = await api.get('/rides/active');
      // A trip that finished while the app was closed still deserves its fare summary and rating prompt.
      let missed = null;
      if (!r && roleRef.current === 'customer') {
        const dismissed = Number(await SecureStore.getItemAsync('dismissedRide').catch(() => null));
        const recent = (await api.get('/rides')).find(
          (x) => x.status === 'completed' && !x.rating && x.id !== dismissed && Date.now() - new Date(x.completedAt) < MISSED_WINDOW_MS
        );
        missed = recent || null;
      }
      setRide((prev) => (r ? r : prev && ['completed', 'cancelled'].includes(prev.status) ? prev : missed));
    } catch {}
  }, []);

  // A driver who opens the app from a notification missed the live offer event, so ask for it.
  const fetchOffer = useCallback(async () => {
    try {
      const o = await api.get('/driver/offer');
      if (o) setOffer({ ...o, receivedAt: Date.now() });
    } catch {}
  }, []);

  const logout = useCallback(async () => {
    await unregisterPush(); // while the token is still valid
    await stopTracking();
    socketRef.current?.disconnect();
    socketRef.current = null;
    setToken(null);
    await SecureStore.deleteItemAsync('token').catch(() => {});
    setUser(null);
    setRide(null);
    setOffer(null);
  }, []);

  const login = useCallback(async (token, u) => {
    setToken(token);
    await SecureStore.setItemAsync('token', token).catch(() => {});
    setUser(u);
  }, []);

  // Restore the saved session on start.
  useEffect(() => {
    setUnauthorizedHandler(() => logout());
    (async () => {
      try {
        const savedLang = await SecureStore.getItemAsync('lang');
        if (savedLang === 'ta' || savedLang === 'en') setLangState(savedLang);
        const token = await SecureStore.getItemAsync('token');
        if (token) {
          setToken(token);
          setUser(await api.get('/me'));
        }
      } catch {
        // Bad or expired token: stay logged out.
      } finally {
        setBooting(false);
      }
    })();
  }, [logout]);

  // Realtime connection while logged in.
  useEffect(() => {
    if (!user || user.role === 'admin') return undefined;
    const token = SecureStore.getItemAsync('token');
    let socket;
    let cancelled = false;
    token.then((tk) => {
      if (cancelled || !tk) return;
      socket = io(API_URL, { auth: { token: tk }, transports: ['websocket'], reconnection: true, reconnectionDelayMax: 8000 });
      socketRef.current = socket;

      socket.on('connect', () => {
        refreshRide();
        if (user.role === 'driver') fetchOffer();
      });
      socket.on('ride:update', (r) =>
        setRide((prev) => {
          if (user.role === 'driver' && r.driverId !== user.id) return prev?.id === r.id ? null : prev;
          if (r.status === 'scheduled') return prev;
          if (prev && prev.id !== r.id && !LIVE.includes(r.status)) return prev;
          return r;
        })
      );
      socket.on('ride:driver_location', (p) => setDriverPos(p));
      socket.on('ride:offer', (o) => {
        setOffer({ ...o, receivedAt: Date.now() });
        Vibration.vibrate([0, 600, 300, 600, 300, 600]);
      });
      socket.on('ride:offer_expired', ({ rideId }) => setOffer((prev) => (prev?.ride.id === rideId ? null : prev)));
      socket.on('ride:assigned', ({ ride: r }) => {
        setRide(r);
        Vibration.vibrate([0, 600, 300, 600]);
      });
      socket.on('ride:removed', ({ rideId }) => {
        setRide((prev) => (prev?.id === rideId ? null : prev));
        setOffer((prev) => (prev?.ride.id === rideId ? null : prev));
        if (user.role === 'driver') Alert.alert('', STRINGS[lang].removed);
      });
    });
    refreshRide();
    const refresh = () => {
      refreshRide();
      if (user.role === 'driver') fetchOffer();
    };
    const sub = AppState.addEventListener('change', (s) => s === 'active' && refresh());
    registerPush();
    const stopWatching = watchPush(refresh);
    return () => {
      cancelled = true;
      sub.remove();
      stopWatching();
      socket?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, user?.role]);

  const value = useMemo(
    () => ({
      booting, user, setUser, lang, setLang, t, ride, setRide, offer, setOffer, driverPos, repeatDrop, setRepeatDrop,
      socket: socketRef, login, logout, refreshRide,
      dismissRide: () => {
        if (ride) SecureStore.setItemAsync('dismissedRide', String(ride.id)).catch(() => {});
        setRide(null);
        setDriverPos(null);
      },
    }),
    [booting, user, lang, setLang, t, ride, offer, driverPos, repeatDrop, login, logout, refreshRide]
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
