import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Vibration } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { io } from 'socket.io-client';
import { API_URL, loadServerUrl } from './config';
import { api, setApiLanguage, setToken, setUnauthorizedHandler } from './api';
import { STRINGS } from './i18n';
import { registerPush, unregisterPush, watchPush } from './push';
import { stopTracking } from './tracking';

const Ctx = createContext(null);
export const useSession = () => useContext(Ctx);

const LIVE = ['requested', 'assigned', 'arrived', 'started'];

export function SessionProvider({ children }) {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState(null); // a driver, or office staff (role 'admin')
  const [lang, setLangState] = useState('en');
  const [ride, setRide] = useState(null); // driver: the ride being shown (live, or just finished)
  const [offer, setOffer] = useState(null); // driver: a ride offered to them right now
  const socketRef = useRef(null);
  const listeners = useRef(new Set()); // office screens subscribe here to live events

  const t = useCallback((k) => STRINGS[lang][k] ?? STRINGS.en[k] ?? k, [lang]);
  useEffect(() => setApiLanguage(lang), [lang]);

  const setLang = useCallback(async (l) => {
    setLangState(l);
    await SecureStore.setItemAsync('lang', l).catch(() => {});
    if (api) api.patch('/me', { language: l }).catch(() => {});
  }, []);

  const refreshRide = useCallback(async () => {
    try {
      const r = await api.get('/rides/active');
      setRide((prev) => (r ? r : prev && ['completed', 'cancelled'].includes(prev.status) ? prev : null));
    } catch {}
  }, []);

  // A driver who opens the app from a notification missed the live offer event, so ask for it.
  const fetchOffer = useCallback(async () => {
    try {
      const o = await api.get('/driver/offer');
      if (o) setOffer((prev) => (prev?.ride.id === o.ride.id ? prev : { ...o, receivedAt: Date.now() }));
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
        await loadServerUrl();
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
    if (!user || (user.role !== 'driver' && user.role !== 'admin')) return undefined;
    const isDriver = user.role === 'driver';
    let socket;
    let cancelled = false;
    SecureStore.getItemAsync('token').then((tk) => {
      if (cancelled || !tk) return;
      socket = io(API_URL, { auth: { token: tk }, transports: ['websocket'], reconnection: true, reconnectionDelayMax: 8000 });
      socketRef.current = socket;

      // Office screens get every event (ride:update, ride:unassigned, driver:location, ...).
      socket.onAny((event, payload) => listeners.current.forEach((fn) => fn(event, payload)));
      if (!isDriver) return;

      socket.on('connect', () => {
        refreshRide();
        fetchOffer();
      });
      socket.on('ride:update', (r) =>
        setRide((prev) => {
          if (r.driverId !== user.id) return prev?.id === r.id ? null : prev;
          if (r.status === 'scheduled') return prev;
          if (prev && prev.id !== r.id && !LIVE.includes(r.status)) return prev;
          return r;
        })
      );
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
        Alert.alert('', STRINGS[lang].removed);
      });
    });
    if (!isDriver) return () => {
      cancelled = true;
      socket?.disconnect();
    };
    refreshRide();
    const refresh = () => {
      refreshRide();
      fetchOffer();
    };
    const sub = AppState.addEventListener('change', (s) => s === 'active' && refresh());
    const poll = setInterval(() => AppState.currentState === 'active' && fetchOffer(), 5000);
    registerPush();
    const stopWatching = watchPush(refresh);
    return () => {
      cancelled = true;
      sub.remove();
      clearInterval(poll);
      stopWatching();
      socket?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, user?.role]);

  const subscribe = useCallback((fn) => {
    listeners.current.add(fn);
    return () => listeners.current.delete(fn);
  }, []);

  const value = useMemo(
    () => ({
      booting, user, setUser, lang, setLang, t, ride, setRide, offer, setOffer,
      socket: socketRef, subscribe, login, logout, refreshRide,
      dismissRide: () => setRide(null),
    }),
    [booting, user, lang, setLang, t, ride, offer, subscribe, login, logout, refreshRide]
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
