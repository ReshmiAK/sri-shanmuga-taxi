import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, BackHandler, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LiveMap } from '../components/LiveMap';
import { PlacePicker } from '../components/PlacePicker';
import * as Location from 'expo-location';
import { api } from '../api';
import { useSession } from '../session';
import { useRoutePath } from '../useRoutePath';
import { POPULAR, SERVICE_CENTER, inServiceArea } from '../config';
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
  const { t, setRide, repeatDrop, setRepeatDrop } = useSession();
  const insets = useSafeAreaInsets();
  const { height: screenH } = useWindowDimensions();
  const mapRef = useRef(null);
  const geoSeq = useRef(0);

  const [stage, setStage] = useState('home'); // home | options
  const [pickup, setPickup] = useState({ lat: SERVICE_CENTER.latitude, lng: SERVICE_CENTER.longitude, address: '' });
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const [drop, setDrop] = useState(null);
  const [places, setPlaces] = useState([]); // saved places: { label, address, lat, lng }
  const [recent, setRecent] = useState([]); // places chosen lately: { address, lat, lng }
  const [editingPickup, setEditingPickup] = useState(false); // typing a pickup place instead of dragging the map
  const [pickupQuery, setPickupQuery] = useState('');
  const [pickupResults, setPickupResults] = useState(null);
  const [placeTarget, setPlaceTarget] = useState(null); // 'Home' | 'Work' while its address is being set from the list
  const [picker, setPicker] = useState(null); // 'pickup' | 'drop' while the route's start or end is being changed
  const pickedRef = useRef(null); // a pickup chosen from search keeps its name while the map settles on it

  const [tripType, setTripType] = useState('local');
  const [roundTrip, setRoundTrip] = useState(false);
  const [days, setDays] = useState(1);
  const [when, setWhen] = useState('now');
  const [pay, setPay] = useState('cash');
  const [est, setEst] = useState(null);
  const [estError, setEstError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sheetH, setSheetH] = useState(320);

  // Start at the customer's location.
  const goToMe = useCallback(async () => {
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') return;
      const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      const { latitude, longitude } = p.coords;
      if (inServiceArea(latitude, longitude)) mapRef.current?.flyTo(latitude, longitude, 16);
      else mapRef.current?.flyTo(SERVICE_CENTER.latitude, SERVICE_CENTER.longitude, 15); // outside Tamil Nadu: stay on Dharmapuri
    } catch {}
  }, []);
  useEffect(() => {
    goToMe();
  }, [goToMe]);

  // The customer's saved places (Home, Work, ...).
  useEffect(() => {
    api.get('/me/places').then(setPlaces).catch(() => {});
    api.get('/me/recent').then(setRecent).catch(() => {});
  }, []);

  // Home and Work are stored under English names; show them in the customer's language.
  const placeName = (label) => (label === 'Home' ? t('home') : label === 'Work' ? t('work') : label);

  async function savePlace(label) {
    if (!drop) return;
    try {
      const saved = await api.put(`/me/places/${encodeURIComponent(label)}`, { address: drop.address, lat: drop.lat, lng: drop.lng });
      setPlaces((cur) => [...cur.filter((p) => p.label !== label), saved]);
      Alert.alert('', `${placeName(label)}: ${t('placeSaved')}`);
    } catch (e) {
      Alert.alert('', e.message);
    }
  }

  // Home or Work set from the list: the customer searches the place and it is saved at once.
  async function savePlaceFromPicker(p) {
    const label = placeTarget;
    setPlaceTarget(null);
    try {
      const saved = await api.put(`/me/places/${encodeURIComponent(label)}`, { address: p.address.slice(0, 300), lat: p.lat, lng: p.lng });
      setPlaces((cur) => [...cur.filter((x) => x.label !== label), saved]);
      Alert.alert('', `${placeName(label)}: ${t('placeSaved')}`);
    } catch (e) {
      Alert.alert('', e.message);
    }
  }

  function removePlace(label) {
    Alert.alert(placeName(label), t('removePlaceAsk'), [
      { text: t('no'), style: 'cancel' },
      {
        text: t('remove'),
        style: 'destructive',
        onPress: async () => {
          try {
            await api.del(`/me/places/${encodeURIComponent(label)}`);
            setPlaces((cur) => cur.filter((p) => p.label !== label));
          } catch (e) {
            Alert.alert('', e.message);
          }
        },
      },
    ]);
  }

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
        if (live) setNearby((prev) => (JSON.stringify(prev) === JSON.stringify(r) ? prev : r)); // no redraw when nothing moved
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
        const kept = pickedRef.current;
        if (seq === geoSeq.current) setPickup({ lat, lng, address: kept && Date.now() < kept.until ? kept.address : a.address });
      } catch {}
    }, 700);
  }

  // Search for a pickup place as the customer types in the pickup box.
  useEffect(() => {
    const q = pickupQuery.trim();
    if (!editingPickup || q.length < 3) {
      setPickupResults(null);
      return undefined;
    }
    let stale = false;
    const id = setTimeout(async () => {
      try {
        const r = await api.get(`/places/search?q=${encodeURIComponent(q)}`);
        if (!stale) setPickupResults(r);
      } catch {
        if (!stale) setPickupResults([]);
      }
    }, 350);
    return () => {
      stale = true;
      clearTimeout(id);
    };
  }, [pickupQuery, editingPickup]);

  function closePickupSearch() {
    Keyboard.dismiss();
    setEditingPickup(false);
    setPickupQuery('');
    setPickupResults(null);
  }

  function choosePickup(p) {
    const address = p.address.toLowerCase().includes(p.name.toLowerCase()) ? p.address : `${p.name}, ${p.address}`;
    pickedRef.current = { address, until: Date.now() + 3000 };
    setPickup({ lat: p.lat, lng: p.lng, address });
    mapRef.current?.flyTo(p.lat, p.lng, 16);
    closePickupSearch();
  }

  // Android Back steps out one level at a time: a picker, the pickup box, search results, then the fare screen.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (placeTarget) { setPlaceTarget(null); return true; }
      if (picker) { setPicker(null); return true; }
      if (editingPickup) { closePickupSearch(); return true; }
      if (stage === 'options') { back(); return true; }
      if (query) { setQuery(''); setResults(null); Keyboard.dismiss(); return true; }
      return false;
    });
    return () => sub.remove();
  });

  // Changing the pickup or the drop after the route was chosen keeps everything else (trip type, time, payment).
  function pickNewPickup(p) {
    const address = p.address.toLowerCase().includes(p.name.toLowerCase()) ? p.address : `${p.name}, ${p.address}`;
    setPickup({ lat: p.lat, lng: p.lng, address });
    setPicker(null);
    setEst(null);
    setTimeout(() => mapRef.current?.fit([{ lat: p.lat, lng: p.lng }, { lat: drop.lat, lng: drop.lng }], { top: 120, bottom: 460 }), 300);
  }
  function pickNewDrop(p) {
    setPicker(null);
    chooseDrop({ lat: p.lat, lng: p.lng, address: p.address, name: p.name });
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
    // Remember it for next time (best effort), and show it at the top of Recent straight away.
    setRecent((cur) => [d, ...cur.filter((p) => p.address !== d.address)].slice(0, 8));
    api.post('/me/recent', d).catch(() => {});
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

  // A past trip's "Book again": go straight to the options for that destination.
  useEffect(() => {
    if (!repeatDrop) return;
    const place = repeatDrop;
    setRepeatDrop(null);
    chooseDrop({ lat: place.lat, lng: place.lng, address: place.address, name: place.address });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repeatDrop]);

  function back() {
    setStage('home');
    // Return the map to the pickup point: the pin in the middle of the map is the pickup.
    setTimeout(() => mapRef.current?.flyTo(pickupRef.current.lat, pickupRef.current.lng, 15), 100);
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
  }, [stage, drop, pickup.lat, pickup.lng, tripType, roundTrip, days, when]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const etaText = nearby.length ? t('minAway').replace('{n}', nearby[0].etaMin) : null;

  return (
    <View style={{ flex: 1 }}>
      <LiveMap ref={mapRef} markers={markers} route={path?.points} onMove={stage === 'home' ? onRegionDone : undefined} bottomPad={stage === 'home' ? sheetH : 0} />

      {stage === 'home' && (
        <View pointerEvents="none" style={[s.pinWrap, { bottom: sheetH }]}>
          <View style={s.pinBox}>
            <View style={s.pin} />
            <View style={s.pinStem} />
            <View style={s.pinTip} />
          </View>
        </View>
      )}

      {stage === 'home' ? (
        <>
          <Pressable onPress={() => setEditingPickup(true)} style={[s.pickupCard, { top: insets.top + 10 }]} accessibilityLabel={t('changePickup')}>
            <View style={s.pickupDot} />
            <View style={{ flex: 1 }}>
              <Text style={s.pickupLabel}>{t('pickup')}</Text>
              {editingPickup ? (
                <TextInput autoFocus value={pickupQuery} onChangeText={setPickupQuery} placeholder={t('searchPickup')} placeholderTextColor="#8A8A8A" style={s.pickupInput} returnKeyType="search" />
              ) : (
                <Text numberOfLines={1} style={s.pickupText}>{pickup.address || '…'}</Text>
              )}
            </View>
            {editingPickup ? (
              <Pressable onPress={closePickupSearch} hitSlop={12}><Text style={s.pickupClose}>✕</Text></Pressable>
            ) : (
              <Text style={s.pickupEdit}>{t('changePickup')}</Text>
            )}
          </Pressable>
          {editingPickup && pickupResults ? (
            <View style={[s.pickupResults, { top: insets.top + 10 + 66 }]}>
              <ScrollView keyboardShouldPersistTaps="handled">
                {pickupResults.length === 0 && <Muted style={{ padding: 10 }}>{t('noResults')}</Muted>}
                {pickupResults.map((p, i) => (
                  <Pressable key={i} onPress={() => choosePickup(p)} style={s.place}>
                    <View style={s.placeIcon}><Text style={s.placeGlyph}>📍</Text></View>
                    <View style={{ flex: 1 }}>
                      <Text numberOfLines={1} style={s.placeName}>{p.name}</Text>
                      <Text numberOfLines={1} style={s.placeAddr}>{p.address}</Text>
                    </View>
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          ) : null}
        </>
      ) : (
        <Pressable onPress={back} style={[s.roundBtn, { top: insets.top + 10, left: 12 }]} accessibilityLabel={t('back')}>
          <Text style={s.backArrow}>←</Text>
        </Pressable>
      )}

      {stage === 'home' && (
        <Pressable onPress={goToMe} style={[s.roundBtn, { right: 12, bottom: sheetH + 12 }]} accessibilityLabel="My location">
          <View style={s.locDot} />
        </Pressable>
      )}

      <View style={s.sheet} onLayout={(e) => setSheetH(e.nativeEvent.layout.height)}>
        <View style={s.handle} />
        {stage === 'home' ? (
          <>
            <View style={s.searchRow}>
              <View style={s.searchSq} />
              <TextInput value={query} onChangeText={setQuery} placeholder={t('whereTo')} placeholderTextColor="#8A8A8A" style={s.search} returnKeyType="search" />
              {searching && <ActivityIndicator color={C.ink} />}
            </View>
            {results && !searching && (
              <ScrollView style={{ maxHeight: 260, marginTop: 6 }} keyboardShouldPersistTaps="handled">
                {results.length === 0 && <Muted style={{ paddingVertical: 12 }}>{t('noResults')}</Muted>}
                {results.map((p, i) => (
                  <Pressable key={i} onPress={() => chooseDrop(p)} style={s.place}>
                    <View style={s.placeIcon}><Text style={s.placeGlyph}>📍</Text></View>
                    <View style={{ flex: 1 }}>
                      <Text numberOfLines={1} style={s.placeName}>{p.name}</Text>
                      <Text numberOfLines={1} style={s.placeAddr}>{p.address}</Text>
                    </View>
                  </Pressable>
                ))}
              </ScrollView>
            )}
            {!results && (
              <ScrollView style={{ maxHeight: 250, marginTop: 6 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
                <Muted style={{ marginVertical: 6, fontWeight: '600' }}>{t('savedPlaces')}</Muted>
                {['Home', 'Work'].map((label) => {
                  const p = places.find((x) => x.label === label);
                  return (
                    <Pressable
                      key={label}
                      onPress={() => (p ? chooseDrop({ lat: p.lat, lng: p.lng, address: p.address, name: label }) : setPlaceTarget(label))}
                      onLongPress={() => p && removePlace(label)}
                      style={s.place}
                    >
                      <View style={s.placeIcon}><Text style={s.placeGlyph}>{label === 'Home' ? '🏠' : '💼'}</Text></View>
                      <View style={{ flex: 1 }}>
                        <Text style={s.placeName}>{placeName(label)}</Text>
                        <Text numberOfLines={1} style={s.placeAddr}>{p ? p.address : t('tapToSet')}</Text>
                      </View>
                      <Pressable onPress={() => setPlaceTarget(label)} hitSlop={12} accessibilityRole="button" accessibilityLabel={placeName(label)}>
                        <Text style={s.rChange}>{p ? t('changePickup') : t('setIt')}</Text>
                      </Pressable>
                    </Pressable>
                  );
                })}
                {places
                  .filter((p) => p.label !== 'Home' && p.label !== 'Work')
                  .map((p) => (
                    <Pressable key={p.label} onPress={() => chooseDrop({ lat: p.lat, lng: p.lng, address: p.address, name: p.label })} onLongPress={() => removePlace(p.label)} style={s.place}>
                      <View style={s.placeIcon}><Text style={s.placeGlyph}>⭐</Text></View>
                      <View style={{ flex: 1 }}>
                        <Text style={s.placeName}>{p.label}</Text>
                        <Text numberOfLines={1} style={s.placeAddr}>{p.address}</Text>
                      </View>
                    </Pressable>
                  ))}
                {recent.length > 0 && <Muted style={{ marginVertical: 6, fontWeight: '600' }}>{t('recent')}</Muted>}
                {recent.map((p) => (
                  <Pressable key={p.address} onPress={() => chooseDrop(p)} style={s.place}>
                    <View style={s.placeIcon}><Text style={s.placeGlyph}>🕘</Text></View>
                    <View style={{ flex: 1 }}>
                      <Text numberOfLines={1} style={s.placeName}>{p.address.split(',')[0]}</Text>
                      <Text numberOfLines={1} style={s.placeAddr}>{p.address}</Text>
                    </View>
                  </Pressable>
                ))}
                <Muted style={{ marginVertical: 6, fontWeight: '600' }}>{t('popular')}</Muted>
                {POPULAR.map((p) => (
                  <Pressable key={p.name} onPress={() => chooseDrop(p)} style={s.place}>
                    <View style={s.placeIcon}><Text style={s.placeGlyph}>📍</Text></View>
                    <View style={{ flex: 1 }}>
                      <Text style={s.placeName}>{p.name}</Text>
                      <Text style={s.placeAddr}>{km(pickup, { lat: p.lat, lng: p.lng }).toFixed(0)} km</Text>
                    </View>
                  </Pressable>
                ))}
              </ScrollView>
            )}
          </>
        ) : (
          <>
            <ScrollView style={{ maxHeight: Math.max(340, Math.round(screenH * 0.58)) }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              <View style={s.routeCard}>
                <View style={s.timeline}>
                  <View style={s.tlDot} />
                  <View style={s.tlLine} />
                  <View style={s.tlSq} />
                </View>
                <View style={{ flex: 1 }}>
                  <Pressable onPress={() => setPicker('pickup')} style={s.rRow} accessibilityLabel={t('pickup')}>
                    <Text numberOfLines={1} style={[s.rAddr, { flex: 1 }]}>{pickup.address || t('pickup')}</Text>
                    <Text style={s.rChange}>{t('changePickup')}</Text>
                  </Pressable>
                  <View style={s.rDiv} />
                  <Pressable onPress={() => setPicker('drop')} style={s.rRow} accessibilityLabel={t('drop')}>
                    <Text numberOfLines={1} style={[s.rAddr, { flex: 1 }]}>{drop?.address}</Text>
                    <Text style={s.rChange}>{t('changePickup')}</Text>
                  </Pressable>
                </View>
              </View>

              <View style={s.saveRow}>
                <Muted style={{ marginRight: 8 }}>{t('saveAs')}</Muted>
                {['Home', 'Work'].map((label) => {
                  const on = places.some((p) => p.label === label && Math.abs(p.lat - drop.lat) < 1e-5 && Math.abs(p.lng - drop.lng) < 1e-5);
                  return <Chip key={label} label={(on ? '✓ ' : '') + placeName(label)} on={on} onPress={() => savePlace(label)} />;
                })}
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
              {!est && !estError && <ActivityIndicator style={{ marginVertical: 18 }} color={C.ink} />}
              {est && (
                <>
                  <View style={s.distBox}>
                    <View>
                      <Text style={s.distLabel}>{t('tripDistance')}</Text>
                      <Text style={s.distNum}>{est.distanceKm} km</Text>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={s.distDur}>{fmtDur(est.durationMin)}</Text>
                      {est.routeSource === 'estimate' ? <Text style={s.distLabel}>(approx.)</Text> : null}
                    </View>
                  </View>
                  <View style={s.rideOpt}>
                    <Text style={s.car}>🚕</Text>
                    <View style={{ flex: 1 }}>
                      <Text style={s.optTitle}>{t('cabLabel')}</Text>
                      {etaText ? <Text style={s.optSub}>{etaText}</Text> : null}
                    </View>
                    <Text style={s.optFare}>{inr(estimatedFare)}</Text>
                  </View>
                  <Muted style={{ marginTop: 8 }}>{t('anyVehicle')}</Muted>
                </>
              )}

              <Muted style={s.secLabel}>{t('when')}</Muted>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                {[['now', 'now'], ['1h', 'in1h'], ['3h', 'in3h'], ['tomorrow', 'tomorrow']].map(([k, label]) => (
                  <Chip key={k} label={t(label)} on={when === k} onPress={() => setWhen(k)} />
                ))}
              </ScrollView>

              <Muted style={s.secLabel}>{t('payment')}</Muted>
              <Seg value={pay} onChange={setPay} options={[{ value: 'cash', label: t('cash') }, { value: 'upi', label: t('upi') }]} />
              <Muted style={{ marginTop: 8, marginBottom: 10 }}>{t('payDriver')}</Muted>
            </ScrollView>
            <Button kind="primary" title={estimatedFare != null ? `${t('confirmRide')} · ${inr(estimatedFare)}` : t('confirmRide')} onPress={book} busy={busy} disabled={estimatedFare == null} style={{ marginTop: 10 }} />
          </>
        )}
      </View>
      {placeTarget && <PlacePicker title={t('setPlaceTitle').replace('{name}', placeName(placeTarget))} suggestions={recent} onPick={savePlaceFromPicker} onClose={() => setPlaceTarget(null)} />}
      {picker === 'pickup' && <PlacePicker title={t('pickup')} onPick={pickNewPickup} onClose={() => setPicker(null)} />}
      {picker === 'drop' && <PlacePicker title={t('drop')} suggestions={recent} onPick={pickNewDrop} onClose={() => setPicker(null)} />}
    </View>
  );
}

const fmtDur = (min) => (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`);

const SHADOW = { shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 10, shadowOffset: { width: 0, height: 3 }, elevation: 6 };

const s = StyleSheet.create({
  // The tip of the pin is the middle of the map that the sheet leaves visible, which is the pickup point.
  pinWrap: { position: 'absolute', left: 0, right: 0, top: 0, alignItems: 'center', justifyContent: 'center' },
  pinBox: { alignItems: 'center', marginBottom: 46 },
  pin: { width: 26, height: 26, borderRadius: 13, backgroundColor: C.ink, borderWidth: 5, borderColor: '#fff', ...SHADOW },
  pinStem: { width: 4, height: 16, backgroundColor: C.ink, marginTop: -2 },
  pinTip: { width: 10, height: 4, borderRadius: 2, backgroundColor: 'rgba(0,0,0,0.25)', marginTop: 0 },
  pickupCard: { position: 'absolute', left: 12, right: 12, flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#fff', borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, ...SHADOW },
  pickupDot: { width: 12, height: 12, borderRadius: 6, backgroundColor: C.green },
  pickupLabel: { fontSize: 12, color: C.muted, fontWeight: '600' },
  pickupText: { fontSize: 15, fontWeight: '700', color: C.ink },
  pickupInput: { fontSize: 15, fontWeight: '700', color: C.ink, padding: 0, minHeight: 22 },
  pickupEdit: { fontSize: 13, fontWeight: '800', color: C.focus },
  pickupClose: { fontSize: 18, fontWeight: '800', color: C.muted },
  pickupResults: { position: 'absolute', left: 12, right: 12, maxHeight: 300, backgroundColor: '#fff', borderRadius: 14, padding: 8, ...SHADOW },
  roundBtn: { position: 'absolute', width: 48, height: 48, borderRadius: 24, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', ...SHADOW },
  backArrow: { fontSize: 24, color: C.ink, marginTop: -2 },
  locDot: { width: 20, height: 20, borderRadius: 10, borderWidth: 5, borderColor: C.focus },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: '#fff', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 20, ...SHADOW },
  handle: { alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: '#D9D9D9', marginBottom: 12 },
  searchRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: C.fill, borderRadius: 14, paddingHorizontal: 14, minHeight: 56, gap: 12 },
  searchSq: { width: 12, height: 12, backgroundColor: C.ink },
  search: { flex: 1, fontSize: 18, fontWeight: '600', color: C.ink, paddingVertical: 10 },
  place: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10 },
  placeIcon: { width: 40, height: 40, borderRadius: 20, backgroundColor: C.fill, alignItems: 'center', justifyContent: 'center' },
  placeGlyph: { fontSize: 16 },
  placeName: { fontSize: 16, fontWeight: '700', color: C.ink },
  placeAddr: { fontSize: 13, color: C.muted, marginTop: 1 },
  saveRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 },
  routeCard: { flexDirection: 'row', gap: 12, backgroundColor: C.fill, borderRadius: 14, padding: 14, marginBottom: 12 },
  timeline: { alignItems: 'center', paddingVertical: 4 },
  tlDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: C.green },
  tlLine: { width: 2, flex: 1, backgroundColor: '#C8C8C8', marginVertical: 3 },
  tlSq: { width: 10, height: 10, backgroundColor: C.ink },
  rAddr: { fontSize: 15, fontWeight: '600', color: C.ink },
  rDiv: { height: 1, backgroundColor: '#DCDCDC', marginVertical: 10 },
  rRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 30 },
  rChange: { fontSize: 13, fontWeight: '800', color: C.focus },
  distBox: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: C.plate, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 12, marginTop: 14, borderWidth: 2, borderColor: C.plateInk },
  distLabel: { fontSize: 12, fontWeight: '700', color: C.plateInk },
  distNum: { fontSize: 34, fontWeight: '900', color: C.plateInk, lineHeight: 40 },
  distDur: { fontSize: 18, fontWeight: '800', color: C.plateInk },
  outRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8 },
  stepBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: C.fill, alignItems: 'center', justifyContent: 'center' },
  stepTxt: { fontSize: 20, color: C.ink },
  stepNum: { fontSize: 18, fontWeight: '700', minWidth: 22, textAlign: 'center' },
  err: { color: C.alert, marginVertical: 10 },
  rideOpt: { flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 14, borderWidth: 2, borderColor: C.ink, padding: 14, marginTop: 14 },
  car: { fontSize: 34 },
  optTitle: { fontSize: 18, fontWeight: '800', color: C.ink },
  optSub: { fontSize: 13, color: C.muted, marginTop: 2 },
  optFare: { fontSize: 22, fontWeight: '800', color: C.ink },
  secLabel: { marginTop: 14, marginBottom: 8, fontWeight: '600' },
});
