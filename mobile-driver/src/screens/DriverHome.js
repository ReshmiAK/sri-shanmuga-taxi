import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Linking, Modal, ScrollView, StyleSheet, Text, Vibration, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Location from 'expo-location';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { api } from '../api';
import { useSession } from '../session';
import { C, inr, stamp } from '../theme';
import { Button, Card, Field, Muted, Plate, Seg } from '../components/ui';
import { startTracking, stopTracking } from '../tracking';
import { Application } from './Application';
import { OFFICE_PHONE } from '../config';

const call = (n) => Linking.openURL(`tel:${n}`);
const navigateTo = (lat, lng) => Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`);

const confirmLocationUse = (t) =>
  new Promise((resolve) =>
    Alert.alert(t('locDisclosureTitle'), t('locDisclosureBody'), [
      { text: t('locDisclosureNo'), style: 'cancel', onPress: () => resolve(false) },
      { text: t('locDisclosureOk'), onPress: () => resolve(true) },
    ], { cancelable: false })
  );

function useNow(ms) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/* ------------------------------------------------------------------ Drive */

export function DriverHome() {
  const { t, user, setUser, ride, offer, setOffer, socket, dismissRide, setRide } = useSession();
  const insets = useSafeAreaInsets();
  const [online, setOnline] = useState(user.driver?.status === 'online' || user.driver?.status === 'busy');
  const [busy, setBusy] = useState(false);
  const watcher = useRef(null);
  // The office has not approved this driver yet (or has suspended them): they cannot go online.
  const notApproved = user.driver && user.driver.approved === false;

  const sendLocation = useCallback(
    (coords) => {
      const p = { lat: coords.latitude, lng: coords.longitude, ...(coords.heading >= 0 ? { heading: coords.heading } : {}) };
      if (socket.current?.connected) socket.current.emit('driver:location', p);
      else api.post('/driver/location', p).catch(() => {});
    },
    [socket]
  );

  const labels = { title: t('trackingTitle'), body: t('trackingBody') };
  const remember = useCallback(
    (status) => setUser((u) => (u?.driver ? { ...u, driver: { ...u.driver, status } } : u)),
    [setUser]
  );

  // This screen is rebuilt when the driver switches tabs, so ask the server what the real status is.
  useEffect(() => {
    api.get('/me').then((u) => {
      const on = u.driver?.status === 'online' || u.driver?.status === 'busy';
      setOnline(on);
      setUser(u);
      if (!on) stopTracking();
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // While online: fast updates and an awake screen when the app is open, and a background service so
  // location keeps flowing (and ride offers keep arriving) when the app is closed or the phone is locked.
  useEffect(() => {
    if (!online) return undefined;
    startTracking(labels); // already-granted permission only: the prompt is shown when going online
    let cancelled = false;
    activateKeepAwakeAsync('driving').catch(() => {});
    Location.watchPositionAsync({ accuracy: Location.Accuracy.High, timeInterval: 4000, distanceInterval: 10 }, (loc) => sendLocation(loc.coords))
      .then((sub) => {
        if (cancelled) sub.remove();
        else watcher.current = sub;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      watcher.current?.remove();
      watcher.current = null;
      deactivateKeepAwake('driving');
    };
  }, [online, sendLocation]);

  // An offer disappears when its time runs out.
  const now = useNow(500);
  const secondsLeft = offer ? Math.max(0, Math.ceil((offer.receivedAt + offer.expiresInSec * 1000 - now) / 1000)) : 0;
  useEffect(() => {
    if (offer && secondsLeft === 0) setOffer(null);
  }, [offer, secondsLeft, setOffer]);

  async function toggle() {
    setBusy(true);
    try {
      if (online) {
        await api.post('/driver/status', { online: false });
        await stopTracking();
        remember('offline');
        setOnline(false);
      } else {
        // Google requires a plain explanation, before any permission prompt, of why location is used in the background.
        const had = await Location.getBackgroundPermissionsAsync();
        if (had.status !== 'granted' && !(await confirmLocationUse(t))) return;
        const perm = await Location.requestForegroundPermissionsAsync();
        if (perm.status !== 'granted') return Alert.alert('', t('locationNeeded'));
        const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        await api.post('/driver/status', { online: true, lat: p.coords.latitude, lng: p.coords.longitude });
        remember('online');
        setOnline(true);
        if (!(await startTracking(labels, true))) Alert.alert('', t('backgroundNeeded'));
      }
    } catch (e) {
      Alert.alert('', e.message);
    } finally {
      setBusy(false);
    }
  }

  async function respond(kind) {
    const o = offer;
    setOffer(null);
    Vibration.cancel();
    try {
      const r = await api.post(`/driver/rides/${o.ride.id}/${kind}`, {});
      if (kind === 'accept') setRide(r);
    } catch (e) {
      if (kind === 'accept') Alert.alert('', e.message);
    }
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, paddingTop: insets.top + 16, gap: 14 }} keyboardShouldPersistTaps="handled">
      <View style={s.statusRow}>
        <View style={[s.dot, { backgroundColor: ride && ride.status !== 'completed' && ride.status !== 'cancelled' ? C.orange : online ? C.green : C.muted }]} />
        <View style={{ flex: 1 }}>
          <Text style={s.status}>
            {ride && ride.status !== 'completed' && ride.status !== 'cancelled' ? t('onRide') : online ? t('youAreOnline') : t('youAreOffline')}
          </Text>
          {user.driver?.vehicleNumber ? <Plate>{user.driver.vehicleNumber}</Plate> : null}
        </View>
        {!ride && <Button kind={online ? 'ghost' : 'plate'} title={online ? t('goOffline') : t('goOnline')} onPress={toggle} busy={busy} disabled={notApproved} />}
      </View>

      {notApproved && <Application />}

      {offer && <OfferPopup offer={offer} secondsLeft={secondsLeft} onAccept={() => respond('accept')} onReject={() => respond('reject')} />}

      {ride && <ActiveRide ride={ride} onDone={dismissRide} onGiveBack={() => setRide(null)} />}
    </ScrollView>
  );
}

/* ---------------------------------------------------------- Ride offer popup */

// Shown over everything while a ride is being offered, so it cannot be missed: the fare in big type,
// how far the pickup is, the route, and a bar that drains as the time to answer runs out.
function OfferPopup({ offer, secondsLeft, onAccept, onReject }) {
  const { t } = useSession();
  const insets = useSafeAreaInsets();
  const r = offer.ride;
  const total = Math.max(1, offer.expiresInSec || 20);
  const frac = Math.max(0, Math.min(1, secondsLeft / total));
  const urgent = secondsLeft <= 5;
  const tags = [
    r.tripType === 'outstation' ? t('outstation') : t('local'),
    r.roundTrip ? t('roundTrip') : null,
    r.tripType === 'outstation' && r.days > 1 ? `${r.days} ${t('days')}` : null,
    r.paymentMethod === 'upi' ? t('upi') : t('cash'),
  ].filter(Boolean);

  return (
    <Modal visible transparent animationType="slide" statusBarTranslucent onRequestClose={() => {}}>
      <View style={s.popBackdrop}>
        <View style={[s.popCard, { paddingBottom: Math.max(insets.bottom, 12) + 14 }]}>
          <View style={s.popBarTrack}>
            <View style={[s.popBar, { width: `${frac * 100}%`, backgroundColor: urgent ? C.alert : C.green }]} />
          </View>
          <View style={s.popHead}>
            <Text style={s.popTitle}>{t('newRide')}</Text>
            <View style={[s.popTimer, urgent && { backgroundColor: C.alert }]}>
              <Text style={s.popTimerTxt}>{secondsLeft}s</Text>
            </View>
          </View>

          <Text style={s.popFare}>{inr(r.fareEstimate)}</Text>
          <View style={s.popStats}>
            <View style={s.popStat}>
              <Text style={s.popStatNum}>{offer.pickupDistanceKm}</Text>
              <Text style={s.popStatLbl}>{t('kmAway')}</Text>
            </View>
            <View style={s.popStatDiv} />
            <View style={s.popStat}>
              <Text style={s.popStatNum}>{r.distanceKm}</Text>
              <Text style={s.popStatLbl}>km</Text>
            </View>
          </View>

          <View style={s.popRoute}>
            <View style={s.popTl}>
              <View style={s.popDot} />
              <View style={s.popLine} />
              <View style={s.popSq} />
            </View>
            <View style={{ flex: 1 }}>
              <Text numberOfLines={2} style={s.popAddr}>{r.pickupAddress}</Text>
              <View style={s.popDiv} />
              <Text numberOfLines={2} style={s.popAddr}>{r.dropAddress}</Text>
            </View>
          </View>

          <View style={s.popTags}>
            {tags.map((x) => (
              <View key={x} style={s.popTag}>
                <Text style={s.popTagTxt}>{x}</Text>
              </View>
            ))}
          </View>

          <View style={s.popBtns}>
            <Button style={{ flex: 1 }} kind="ghost" title={t('reject')} onPress={onReject} />
            <Button style={[{ flex: 2 }, s.popAccept]} kind="primary" title={t('accept')} onPress={onAccept} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

/* ------------------------------------------------------------ Active ride */

function ActiveRide({ ride, onDone, onGiveBack }) {
  const { t, setRide } = useSession();
  const [otp, setOtp] = useState('');
  const [finishing, setFinishing] = useState(false);
  const [extra, setExtra] = useState('');
  const [wait, setWait] = useState('');
  const [pay, setPay] = useState(ride.paymentMethod || 'cash');
  const [busy, setBusy] = useState(false);

  async function step(path, body) {
    setBusy(true);
    try {
      setRide(await api.post(`/driver/rides/${ride.id}/${path}`, body || {}));
    } catch (e) {
      Alert.alert('', e.message);
    } finally {
      setBusy(false);
    }
  }

  function giveBack() {
    Alert.alert(t('giveBack'), '', [
      { text: t('no'), style: 'cancel' },
      {
        text: t('yes'),
        style: 'destructive',
        onPress: async () => {
          try {
            await api.post(`/rides/${ride.id}/cancel`, {});
            onGiveBack();
          } catch (e) {
            Alert.alert('', e.message);
          }
        },
      },
    ]);
  }

  if (ride.status === 'completed') {
    return (
      <Card style={{ gap: 6 }}>
        <Text style={s.offerTitle}>{t('completed')}</Text>
        <Muted>{t('collect')}</Muted>
        <Text style={s.fareBig}>{inr(ride.fareFinal)}</Text>
        <Muted>{ride.paymentMethod === 'upi' ? t('upi') : t('cash')}</Muted>
        <Button kind="primary" title={t('done')} onPress={onDone} style={{ marginTop: 10 }} />
      </Card>
    );
  }
  if (ride.status === 'cancelled') {
    return (
      <Card style={{ gap: 6 }}>
        <Text style={s.offerTitle}>{t('cancelled')}</Text>
        <Button kind="primary" title={t('done')} onPress={onDone} style={{ marginTop: 10 }} />
      </Card>
    );
  }

  const heading = ride.status === 'started' ? ride.dropAddress : ride.pickupAddress;
  const target = ride.status === 'started' ? [ride.dropLat, ride.dropLng] : [ride.pickupLat, ride.pickupLng];

  return (
    <Card style={{ gap: 10 }}>
      <View style={s.row}>
        <View style={{ flex: 1 }}>
          <Muted>{t('customer')}</Muted>
          <Text style={s.name}>{ride.customerName || t('customer')}</Text>
        </View>
        <Button title={t('call')} onPress={() => call(ride.customerPhone)} />
      </View>

      <View>
        <Muted>{ride.status === 'started' ? t('drop') : t('pickup')}</Muted>
        <Text style={s.addr}>{heading}</Text>
      </View>
      <Button kind="plate" title={t('navigate')} onPress={() => navigateTo(target[0], target[1])} />

      <View style={s.row}>
        <Muted>{t('fare')}</Muted>
        <Text style={s.fare}>{inr(ride.fareEstimate)}</Text>
        <Muted>· {ride.tripType === 'outstation' ? t('outstation') : t('local')}</Muted>
      </View>

      {ride.status === 'assigned' && <Button kind="primary" title={t('arrived')} onPress={() => step('arrived')} busy={busy} />}

      {ride.status === 'arrived' && (
        <>
          <Field label={t('enterOtp')} value={otp} onChangeText={setOtp} keyboardType="number-pad" maxLength={4} style={{ marginBottom: 0 }} />
          <Button kind="primary" title={t('startTrip')} onPress={() => step('start', { otp })} busy={busy} disabled={otp.length !== 4} />
        </>
      )}

      {ride.status === 'started' && !finishing && <Button kind="primary" title={t('completeTrip')} onPress={() => setFinishing(true)} />}

      {ride.status === 'started' && finishing && (
        <>
          <Field label={t('extra')} value={extra} onChangeText={setExtra} keyboardType="number-pad" placeholder="0" style={{ marginBottom: 0 }} />
          <Field label={t('waiting')} value={wait} onChangeText={setWait} keyboardType="number-pad" placeholder="0" style={{ marginBottom: 0 }} />
          <Muted>{t('payment')}</Muted>
          <Seg value={pay} onChange={setPay} options={[{ value: 'cash', label: t('cash') }, { value: 'upi', label: t('upi') }]} />
          <Button
            kind="primary"
            title={t('completeTrip')}
            busy={busy}
            onPress={() => step('complete', { extraCharges: Number(extra) || 0, waitingMin: Number(wait) || 0, paymentMethod: pay })}
          />
        </>
      )}

      {(ride.status === 'assigned' || ride.status === 'arrived') && <Button kind="danger" title={t('giveBack')} onPress={giveBack} />}
    </Card>
  );
}

/* --------------------------------------------------------------- Earnings */

export function Earnings() {
  const { t } = useSession();
  const insets = useSafeAreaInsets();
  const [data, setData] = useState(null);
  const [trips, setTrips] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    Promise.all([api.get('/driver/earnings'), api.get('/rides')])
      .then(([e, r]) => {
        setData(e);
        setTrips(r);
      })
      .catch((e) => setErr(e.message));
  }, []);

  const Box = ({ title, v }) => (
    <Card style={{ flex: 1 }}>
      <Muted>{title}</Muted>
      <Text style={s.fareBig}>{inr(v.net)}</Text>
      <Muted>
        {v.trips} · {t('totalFare')} {inr(v.gross)}
      </Muted>
    </Card>
  );

  return (
    <ScrollView style={{ flex: 1, backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, paddingTop: insets.top + 16, gap: 12 }}>
      <Text style={s.title}>{t('earnings')}</Text>
      {err ? <Text style={{ color: C.alert }}>{err}</Text> : null}
      {data && (
        <View style={s.row}>
          <Box title={t('today')} v={data.today} />
          <Box title={t('week')} v={data.week} />
        </View>
      )}
      <Muted>{t('net')}</Muted>
      <Text style={s.title}>{t('trips')}</Text>
      {trips && trips.length === 0 && <Muted>{t('noTrips')}</Muted>}
      {trips?.map((r) => (
        <Card key={r.id} style={{ gap: 4 }}>
          <View style={s.row}>
            <Text style={[s.name, { flex: 1 }]}>#{r.id} · {r.customerName || ''}</Text>
            <Text style={s.fare}>{r.status === 'completed' ? inr(r.fareFinal) : t(r.status === 'cancelled' ? 'cancelled' : 'onTrip')}</Text>
          </View>
          <Muted numberOfLines={1}>{r.pickupAddress} → {r.dropAddress}</Muted>
          <Muted>{stamp(r.createdAt)}</Muted>
        </Card>
      ))}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  popBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  popCard: { backgroundColor: '#fff', borderTopLeftRadius: 26, borderTopRightRadius: 26, padding: 18, paddingTop: 14, gap: 12 },
  popBarTrack: { height: 6, borderRadius: 3, backgroundColor: C.fill, overflow: 'hidden' },
  popBar: { height: 6, borderRadius: 3 },
  popHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  popTitle: { fontSize: 20, fontWeight: '800', color: C.ink },
  popTimer: { backgroundColor: C.ink, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 4 },
  popTimerTxt: { color: '#fff', fontWeight: '800', fontSize: 15 },
  popFare: { fontSize: 46, fontWeight: '800', color: C.ink, letterSpacing: -1 },
  popStats: { flexDirection: 'row', alignItems: 'center', backgroundColor: C.fill, borderRadius: 14, paddingVertical: 10 },
  popStat: { flex: 1, alignItems: 'center' },
  popStatNum: { fontSize: 20, fontWeight: '800', color: C.ink },
  popStatLbl: { fontSize: 12, color: C.muted, fontWeight: '600' },
  popStatDiv: { width: 1, height: 30, backgroundColor: '#DCDCDC' },
  popRoute: { flexDirection: 'row', gap: 12 },
  popTl: { alignItems: 'center', paddingVertical: 4 },
  popDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: C.green },
  popLine: { width: 2, flex: 1, backgroundColor: '#C8C8C8', marginVertical: 3 },
  popSq: { width: 10, height: 10, backgroundColor: C.ink },
  popAddr: { fontSize: 15, fontWeight: '600', color: C.ink },
  popDiv: { height: 1, backgroundColor: '#ECECEC', marginVertical: 9 },
  popTags: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  popTag: { backgroundColor: C.fill, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4 },
  popTagTxt: { fontSize: 12, fontWeight: '700', color: C.ink2 },
  popBtns: { flexDirection: 'row', gap: 10, marginTop: 4 },
  popAccept: { backgroundColor: C.green },
  pending: { backgroundColor: '#FFF7E0', borderColor: '#F0D58A', gap: 4 },
  pendingTitle: { fontSize: 17, fontWeight: '800', color: C.ink },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#fff', borderRadius: 14, padding: 14, borderWidth: 1, borderColor: C.line },
  dot: { width: 14, height: 14, borderRadius: 7 },
  status: { fontSize: 17, fontWeight: '700', color: C.ink, marginBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  offer: { borderColor: C.plateInk, borderWidth: 2, gap: 4, backgroundColor: '#fffbe6' },
  offerTitle: { flex: 1, fontSize: 18, fontWeight: '800', color: C.ink },
  timer: { fontSize: 22, fontWeight: '800', color: C.alert },
  fareBig: { fontSize: 34, fontWeight: '800', color: C.ink },
  fare: { fontSize: 20, fontWeight: '800', color: C.ink },
  addr: { fontSize: 16, color: C.ink, fontWeight: '500' },
  name: { fontSize: 18, fontWeight: '700', color: C.ink },
  title: { fontSize: 22, fontWeight: '800', color: C.ink },
});
