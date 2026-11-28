import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { io } from 'socket.io-client';
import { API_URL, loadServerUrl } from './config';
import { api, setApiLanguage, setToken, setUnauthorizedHandler } from './api';
import { STRINGS } from './i18n';
import { registerPush, unregisterPush, watchPush } from './push';

const Ctx = createContext(null);
export const useSession = () => useContext(Ctx);
// The driver's live position changes every few seconds, so it is kept apart from the rest of the session.
const PosCtx = createContext(null);
export const useDriverPos = () => useContext(PosCtx);

const LIVE = ['requested', 'assigned', 'arrived', 'started'];
const MISSED_WINDOW_MS = 6 * 60 * 60 * 1000;

export function SessionProvider({ children }) {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState(null);
  const [lang, setLangState] = useState('en');
  const [ride, setRide] = useState(null); // the ride being shown (live, or just finished)
  const [driverPos, setDriverPos] = useState(null);
  const [repeatDrop, setRepeatDrop] = useState(null); // a past trip's drop to book again
  const socketRef = useRef(null);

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
      // A trip that finished while the app was closed still deserves its fare summary and rating prompt.
      let missed = null;
      if (!r) {
        const dismissed = Number(await SecureStore.getItemAsync('dismissedRide').catch(() => null));
        const recent = (await api.get('/rides')).find(
          (x) => x.status === 'completed' && !x.rating && x.id !== dismissed && Date.now() - new Date(x.completedAt) < MISSED_WINDOW_MS
        );
        missed = recent || null;
      }
      setRide((prev) => (r ? r : prev && ['completed', 'cancelled'].includes(prev.status) ? prev : missed));
    } catch {}
  }, []);

  const logout = useCallback(async () => {
    await unregisterPush(); // while the token is still valid
    socketRef.current?.disconnect();
    socketRef.current = null;
    setToken(null);
    await SecureStore.deleteItemAsync('token').catch(() => {});
    setUser(null);
    setRide(null);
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
    if (!user || user.role !== 'customer') return undefined;
    const token = SecureStore.getItemAsync('token');
    let socket;
    let cancelled = false;
    token.then((tk) => {
      if (cancelled || !tk) return;
      socket = io(API_URL, { auth: { token: tk }, transports: ['websocket'], reconnection: true, reconnectionDelayMax: 8000 });
      socketRef.current = socket;

      socket.on('connect', refreshRide);
      socket.on('ride:update', (r) =>
        setRide((prev) => {
          if (r.status === 'scheduled') return prev;
          if (prev && prev.id !== r.id && !LIVE.includes(r.status)) return prev;
          return r;
        })
      );
      socket.on('ride:driver_location', (p) => setDriverPos(p));
    });
    refreshRide();
    const sub = AppState.addEventListener('change', (s) => s === 'active' && refreshRide());
    registerPush();
    const stopWatching = watchPush(refreshRide);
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
      booting, user, setUser, lang, setLang, t, ride, setRide, repeatDrop, setRepeatDrop,
      socket: socketRef, login, logout, refreshRide,
      dismissRide: () => {
        if (ride) SecureStore.setItemAsync('dismissedRide', String(ride.id)).catch(() => {});
        setRide(null);
        setDriverPos(null);
      },
    }),
    [booting, user, lang, setLang, t, ride, repeatDrop, login, logout, refreshRide]
  );
  return (
    <Ctx.Provider value={value}>
      <PosCtx.Provider value={driverPos}>{children}</PosCtx.Provider>
    </Ctx.Provider>
  );
}
