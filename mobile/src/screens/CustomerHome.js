import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LiveMap } from '../components/LiveMap';
import * as Location from 'expo-location';
import { api } from '../api';
import { useSession } from '../session';
import { useRoutePath } from '../useRoutePath';
import { POPULAR, SERVICE_CENTER } from '../config';
import { C, inr } from '../theme';
import { Button, Chip, Muted, Seg } from '../components/ui';

const km = (a, b) => {
  const r = (d) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

function scheduledAt(when) {
  const d = new Date();
  if (when === 'now') return undefined;
  if (when === '1h') d.setHours(d.getHours() + 1);
  if (when === '3h') d.setHours(d.getHours() + 3);
  if (when === 'tomorrow') {
    d.setDate(d.getDate() + 1);
    d.setHours(7, 0, 0, 0);
  }
  return d.toISOString();
}

export function CustomerHome() {
  const { t, setRide } = useSession();
  const insets = useSafeAreaInsets();
  const mapRef = useRef(null);
  const geoSeq = useRef(0);

  const [stage, setStage] = useState('home'); // home | options
  const [pickup, setPickup] = useState({ lat: SERVICE_CENTER.latitude, lng: SERVICE_CENTER.longitude, address: '' });
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const [drop, setDrop] = useState(null);

  const [tripType, setTripType] = useState('local');
  const [roundTrip, setRoundTrip] = useState(false);
  const [days, setDays] = useState(1);
  const [when, setWhen] = useState('now');
  const [pay, setPay] = useState('cash');
  const [est, setEst] = useState(null);
  const [estError, setEstError] = useState('');
  const [busy, setBusy] = useState(false);

  // Start at the customer's location.
  const goToMe = useCallback(async () => {
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') return;
      const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      mapRef.current?.flyTo(p.coords.latitude, p.coords.longitude, 16);
    } catch {}
  }, []);
  useEffect(() => {
    goToMe();
  }, [goToMe]);

  // Cars of online drivers around the pickup point, refreshed every few seconds.
  const [nearby, setNearby] = useState([]);
  const pickupRef = useRef(pickup);
  pickupRef.current = pickup;
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const p = pickupRef.current;
        const r = await api.get(`/drivers/nearby?lat=${p.lat}&lng=${p.lng}`);
        if (live) setNearby(r);
      } catch {}
    };
    load();
    const id = setInterval(load, 4000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);

  // The pin in the middle of the map is the pickup point.
  function onRegionDone(r) {
    if (stage !== 'home') return;
    const lat = r.latitude;
    const lng = r.longitude;
    setPickup((p) => ({ lat, lng, address: p.address }));
    const seq = ++geoSeq.current;
    setTimeout(async () => {
      if (seq !== geoSeq.current) return;
      try {
        const a = await api.get(`/places/reverse?lat=${lat}&lng=${lng}`);
        if (seq === geoSeq.current) setPickup({ lat, lng, address: a.address });
      } catch {}
    }, 700);
  }

  // Search as the customer types.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 3) {
      setResults(null);
      return undefined;
    }
    setSearching(true);
    const id = setTimeout(async () => {
      try {
        setResults(await api.get('/places/search?q=' + encodeURIComponent(q)));
      } catch {
        setResults([]);
      } finally {
        setSearching(false);
      }
    }, 450);
    return () => clearTimeout(id);
  }, [query]);

  function chooseDrop(place) {
    Keyboard.dismiss();
    const d = { lat: place.lat, lng: place.lng, address: (place.address || place.name).slice(0, 300) };
    setDrop(d);
    setQuery('');
    setResults(null);
    const far = km(pickup, d) > 45;
    setTripType(far ? 'outstation' : 'local');
    setRoundTrip(false);
    setDays(1);
    setWhen('now');
    setEst(null);
    setStage('options');
    setTimeout(() => mapRef.current?.fit([{ lat: pickup.lat, lng: pickup.lng }, { lat: d.lat, lng: d.lng }], { top: 120, bottom: 460 }), 300);
  }

  function back() {
    setStage('home');
    setDrop(null);
    setEst(null);
    setEstError('');
  }

  // Price the trip whenever the details change.
  useEffect(() => {
    if (stage !== 'options' || !drop) return undefined;
    let live = true;
    const id = setTimeout(async () => {
      try {
        const out = tripType === 'outstation';
        const r = await api.post('/rides/estimate', {
          pickup: { ...pickup, address: pickup.address || undefined },
          drop,
          tripType,
          roundTrip: out && roundTrip,
          days: out ? days : 1,
          ...(scheduledAt(when) ? { scheduledAt: scheduledAt(when) } : {}),
        });
        if (!live) return;
        setEst(r);
        setEstError('');
      } catch (e) {
        if (!live) return;
        if (/Outstation/.test(e.message) && tripType === 'local') return setTripType('outstation');
        setEst(null);
        setEstError(e.message);
      }
    }, 250);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [stage, drop, tripType, roundTrip, days, when]); // eslint-disable-line react-hooks/exhaustive-deps

  const path = useRoutePath(stage === 'options' ? pickup : null, stage === 'options' ? drop : null);

  const markers = [
    ...nearby.map((d) => ({ id: 'car' + d.id, lat: d.lat, lng: d.lng, kind: 'car', label: d.etaMin + ' min' })),
    ...(stage === 'options' ? [{ id: 'pickup', lat: pickup.lat, lng: pickup.lng, kind: 'pickup' }] : []),
    ...(stage === 'options' && drop ? [{ id: 'drop', lat: drop.lat, lng: drop.lng, kind: 'drop' }] : []),
  ];

  // No vehicle type to pick any more: the server sends the ride to the nearest driver of any kind
  // and the fare below is the cheapest active option, as an estimate until one accepts.
  const estimatedFare = est ? Math.min(...est.options.map((o) => o.fare)) : null;

  async function book() {
    setBusy(true);
    try {
      const out = tripType === 'outstation';
      const r = await api.post('/rides', {
        pickup: { ...pickup, address: pickup.address || undefined },
        drop,
        tripType,
        roundTrip: out && roundTrip,
        days: out ? days : 1,
        paymentMethod: pay,
        ...(scheduledAt(when) ? { scheduledAt: scheduledAt(when) } : {}),
      });
      if (r.status === 'scheduled') {
        Alert.alert(t('scheduledFor'), new Date(r.scheduledAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }));
        back();
      } else {
        setRide(r);
      }
    } catch (e) {
      Alert.alert('', e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ flex: 1 }}>
      <LiveMap ref={mapRef} markers={markers} route={path?.points} onMove={stage === 'home' ? onRegionDone : undefined} />

      {stage === 'home' && (
        <View pointerEvents="none" style={s.pinWrap}>
          <View style={s.pin} />
          <View style={s.pinStem} />
        </View>
      )}

      <View style={[s.top, { top: insets.top + 10 }]}>
        <View style={s.pill}>
          <Muted>{t('pickup')}</Muted>
          <Text numberOfLines={1} style={s.pillText}>
            {pickup.address || '…'}
          </Text>
        </View>
        {stage === 'home' && (
          <Pressable onPress={goToMe} style={s.locBtn} accessibilityLabel="My location">
            <View style={s.locDot} />
          </Pressable>
        )}
      </View>

      <View style={s.sheet}>
        {stage === 'home' ? (
          <>
            <TextInput value={query} onChangeText={setQuery} placeholder={t('whereTo')} placeholderTextColor="#98a2b3" style={s.search} returnKeyType="search" />
            {searching && <ActivityIndicator style={{ marginTop: 10 }} color={C.ink} />}
            {results && !searching && (
              <ScrollView style={{ maxHeight: 220 }} keyboardShouldPersistTaps="handled">
                {results.length === 0 && <Muted style={{ paddingVertical: 10 }}>{t('noResults')}</Muted>}
                {results.map((p, i) => (
                  <Pressable key={i} onPress={() => chooseDrop(p)} style={s.result}>
                    <Text style={s.resultName}>{p.name}</Text>
                    <Text numberOfLines={1} style={s.resultAddr}>{p.address}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            )}
            {!results && (
              <View style={{ marginTop: 14 }}>
                <Muted style={{ marginBottom: 8 }}>{t('popular')}</Muted>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                  {POPULAR.map((p) => (
                    <Chip key={p.name} label={p.name} onPress={() => chooseDrop(p)} />
                  ))}
                </View>
              </View>
            )}
          </>
        ) : (
          <>
          <ScrollView style={{ maxHeight: 380 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <View style={s.routeRow}>
              <View style={{ flex: 1 }}>
                <Muted>{t('drop')}</Muted>
                <Text numberOfLines={2} style={s.pillText}>{drop?.address}</Text>
              </View>
              <Button kind="ghost" title={t('back')} onPress={back} />
            </View>

            <Seg value={tripType} onChange={setTripType} options={[{ value: 'local', label: t('local') }, { value: 'outstation', label: t('outstation') }]} />
            {tripType === 'outstation' && (
              <View style={s.outRow}>
                <Chip label={t('roundTrip')} on={roundTrip} onPress={() => setRoundTrip(!roundTrip)} />
                <View style={s.stepper}>
                  <Muted>{t('days')}</Muted>
                  <Pressable onPress={() => setDays(Math.max(1, days - 1))} style={s.stepBtn}><Text style={s.stepTxt}>−</Text></Pressable>
                  <Text style={s.stepNum}>{days}</Text>
                  <Pressable onPress={() => setDays(Math.min(15, days + 1))} style={s.stepBtn}><Text style={s.stepTxt}>+</Text></Pressable>
                </View>
              </View>
            )}

            {estError ? <Text style={s.err}>{estError}</Text> : null}
            {!est && !estError && <ActivityIndicator style={{ marginVertical: 16 }} color={C.ink} />}
            {est && (
              <View style={s.fareCard}>
                <View style={{ flex: 1 }}>
                  <Text style={s.fareLabel}>{t('estimatedFare')}</Text>
                  <Muted>
                    {est.distanceKm} km · {est.durationMin} min{est.routeSource === 'estimate' ? ' (approx.)' : ''}
                  </Muted>
                  <Muted style={{ marginTop: 4 }}>{t('anyVehicle')}</Muted>
                </View>
                <Text style={s.vehFare}>{inr(estimatedFare)}</Text>
              </View>
            )}

            <Muted style={{ marginTop: 12, marginBottom: 6 }}>{t('when')}</Muted>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              {[['now', 'now'], ['1h', 'in1h'], ['3h', 'in3h'], ['tomorrow', 'tomorrow']].map(([k, label]) => (
                <Chip key={k} label={t(label)} on={when === k} onPress={() => setWhen(k)} />
              ))}
            </View>

            <Muted style={{ marginTop: 4, marginBottom: 6 }}>{t('payment')}</Muted>
            <Seg value={pay} onChange={setPay} options={[{ value: 'cash', label: t('cash') }, { value: 'upi', label: t('upi') }]} />
            <Muted style={{ marginTop: 6, marginBottom: 12 }}>{t('payDriver')}</Muted>

          </ScrollView>
          <View style={{ marginTop: 12 }}>
            <Button kind="plate" title={estimatedFare != null ? `${t('book')} · ${inr(estimatedFare)}` : t('book')} onPress={book} busy={busy} disabled={estimatedFare == null} />
          </View>
          </>
        )}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  pinWrap: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  pin: { width: 22, height: 22, borderRadius: 11, backgroundColor: C.plate, borderWidth: 3, borderColor: C.ink, marginBottom: 40 },
  pinStem: { position: 'absolute', width: 3, height: 22, backgroundColor: C.ink, marginTop: 0 },
  top: { position: 'absolute', left: 12, right: 12, flexDirection: 'row', gap: 8 },
  pill: { flex: 1, backgroundColor: '#fff', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 8, borderWidth: 1, borderColor: C.line },
  pillText: { fontSize: 15, fontWeight: '600', color: C.ink },
  locBtn: { width: 52, borderRadius: 12, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: C.line },
  locDot: { width: 18, height: 18, borderRadius: 9, borderWidth: 4, borderColor: C.focus },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: C.bg, borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 16, paddingBottom: 20, borderTopWidth: 1, borderColor: C.line },
  search: { minHeight: 52, borderRadius: 12, backgroundColor: '#fff', borderWidth: 1, borderColor: C.line, paddingHorizontal: 14, fontSize: 17, color: C.ink },
  result: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.line },
  resultName: { fontSize: 16, fontWeight: '600', color: C.ink },
  resultAddr: { fontSize: 13, color: C.muted },
  routeRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  outRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8 },
  stepBtn: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: C.line, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  stepTxt: { fontSize: 20, color: C.ink },
  stepNum: { fontSize: 18, fontWeight: '700', minWidth: 22, textAlign: 'center' },
  err: { color: C.alert, marginVertical: 10 },
  fareCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff', borderRadius: 12, padding: 14, marginVertical: 8, borderWidth: 1.5, borderColor: C.line },
  fareLabel: { fontSize: 16, fontWeight: '700', color: C.ink, marginBottom: 2 },
  vehFare: { fontSize: 22, fontWeight: '800', color: C.ink },
});
