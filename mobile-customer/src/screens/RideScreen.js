import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, Share, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LiveMap } from '../components/LiveMap';
import { api } from '../api';
import { useDriverPos, useSession } from '../session';
import { useRoutePath } from '../useRoutePath';
import { API_URL, OFFICE_PHONE, SERVICE_CENTER } from '../config';
import { C, inr } from '../theme';
import { Button, Card, Muted, Plate } from '../components/ui';
import { DriverSuggestions } from '../components/DriverSuggestions';

const call = (n) => Linking.openURL(`tel:${n}`);

export function RideScreen() {
  const { t, ride, setRide, dismissRide } = useSession();
  const driverPos = useDriverPos();
  const insets = useSafeAreaInsets();
  const { height: screenH } = useWindowDimensions();
  const mapRef = useRef(null);
  const [stars, setStars] = useState(0);
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false); // waiting a long while for a driver
  const [showDrivers, setShowDrivers] = useState(false); // waiting a little while: offer a choice of drivers
  const [sharing, setSharing] = useState(false); // a family link is switched on for this ride

  const live = driverPos && driverPos.rideId === ride.id ? { latitude: driverPos.lat, longitude: driverPos.lng } : null;
  const known = ride.driverLat != null ? { latitude: ride.driverLat, longitude: ride.driverLng } : null;
  const driverAt = live || known;

  useEffect(() => {
    if (ride.status !== 'requested') {
      setSlow(false);
      setShowDrivers(false);
      return undefined;
    }
    const early = setTimeout(() => setShowDrivers(true), 15000);
    const late = setTimeout(() => setSlow(true), 60000);
    return () => {
      clearTimeout(early);
      clearTimeout(late);
    };
  }, [ride.status, ride.id]);

  // Keep pickup, drop and driver in view.
  useEffect(() => {
    const pts = [{ lat: ride.pickupLat, lng: ride.pickupLng }];
    if (ride.status === 'started' || ride.status === 'requested') pts.push({ lat: ride.dropLat, lng: ride.dropLng });
    if (driverAt && ride.status !== 'started') pts.push({ lat: driverAt.latitude, lng: driverAt.longitude });
    const id = setTimeout(
      () => mapRef.current?.fit(pts, { top: 80, bottom: 400 }),
      300
    );
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ride.status, ride.id, driverAt?.latitude, driverAt?.longitude]);

  // Line on the road: driver to pickup while they come, driver to drop on the trip, pickup to drop while waiting.
  const pickupPt = { lat: ride.pickupLat, lng: ride.pickupLng };
  const dropPt = { lat: ride.dropLat, lng: ride.dropLng };
  const driverPt = driverAt ? { lat: driverAt.latitude, lng: driverAt.longitude } : null;
  let from = null;
  let to = null;
  if (ride.status === 'requested') [from, to] = [pickupPt, dropPt];
  else if (ride.status === 'assigned' || ride.status === 'arrived') [from, to] = [driverPt, pickupPt];
  else if (ride.status === 'started') [from, to] = [driverPt || pickupPt, dropPt];
  const path = useRoutePath(from, to);
  // Only quote a time when it is for the driver's live position, not the pickup-to-drop guess.
  const eta =
    path && driverPt && ride.status === 'assigned'
      ? { key: 'etaMin', min: path.durationMin }
      : path && driverPt && ride.status === 'started'
        ? { key: 'tripEtaMin', min: path.durationMin }
        : null;

  const markers = [
    { id: 'pickup', lat: ride.pickupLat, lng: ride.pickupLng, kind: 'pickup' },
    { id: 'drop', lat: ride.dropLat, lng: ride.dropLng, kind: 'drop' },
    ...(driverAt && ['assigned', 'arrived', 'started'].includes(ride.status) ? [{ id: 'driver', lat: driverAt.latitude, lng: driverAt.longitude, kind: 'driver', label: ride.driverName || '' }] : []),
  ];

  // Turns on a link that anyone can open to follow this trip, then hands it to the phone's share sheet.
  async function shareTrip() {
    try {
      const r = await api.post(`/rides/${ride.id}/share`, {});
      setSharing(true);
      const url = r.url || API_URL + r.path;
      await Share.share({ message: t('shareMsg').replace('{url}', url) });
    } catch (e) {
      Alert.alert('', e.message);
    }
  }

  async function stopSharing() {
    try {
      await api.post(`/rides/${ride.id}/unshare`, {});
    } catch {}
    setSharing(false);
  }

  function cancel() {
    Alert.alert(t('cancelAsk'), '', [
      { text: t('no'), style: 'cancel' },
      {
        text: t('yes'),
        style: 'destructive',
        onPress: async () => {
          try {
            setRide(await api.post(`/rides/${ride.id}/cancel`, {}));
          } catch (e) {
            Alert.alert('', e.message);
          }
        },
      },
    ]);
  }

  async function rate() {
    setBusy(true);
    try {
      await api.post(`/rides/${ride.id}/rate`, { rating: stars });
    } catch {
      // Rating is optional; do not block the customer.
    }
    setBusy(false);
    dismissRide();
  }

  const headline = {
    requested: t('finding'),
    assigned: t('driverOnWay'),
    arrived: t('driverArrived'),
    started: t('onTrip'),
    completed: t('completed'),
    cancelled: t('cancelled'),
  }[ride.status];
  const canCancel = ['requested', 'assigned', 'arrived'].includes(ride.status);
  const hasDriver = ride.driverId && ['assigned', 'arrived', 'started'].includes(ride.status);

  const initial = (ride.driverName || '?').trim().charAt(0).toUpperCase();
  const showOtp = ride.status === 'assigned' || ride.status === 'arrived';

  return (
    <View style={{ flex: 1 }}>
      <LiveMap ref={mapRef} markers={markers} route={['requested', 'assigned', 'arrived', 'started'].includes(ride.status) ? path?.points : null} />

      <View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 12) + 8 }]}>
        <View style={s.handle} />
        <ScrollView style={{ maxHeight: Math.max(360, Math.round(screenH * 0.62)) }} showsVerticalScrollIndicator={false}>
          <View style={s.headRow}>
            <View style={{ flex: 1 }}>
              <Text style={s.headline}>{headline}</Text>
              {ride.status === 'assigned' && <Muted style={{ marginTop: 2 }}>{t('meetPickup')}</Muted>}
              {ride.status === 'started' && eta && <Muted style={{ marginTop: 2 }}>{t(eta.key).replace('{n}', eta.min)}</Muted>}
            </View>
            {eta && ride.status === 'assigned' && (
              <View style={s.etaPill}>
                <Text style={s.etaNum}>{eta.min}</Text>
                <Text style={s.etaUnit}>min</Text>
              </View>
            )}
          </View>

          {ride.status === 'requested' && (
            <View style={s.searching}>
              <ActivityIndicator color={C.ink} />
              <Muted style={{ flex: 1 }}>{t('findingHelp')}</Muted>
            </View>
          )}
          {ride.status === 'requested' && showDrivers && <DriverSuggestions ride={ride} />}
          {ride.status === 'requested' && slow && OFFICE_PHONE ? <Button kind="plate" title={t('callOffice')} onPress={() => call(OFFICE_PHONE)} style={{ marginTop: 12 }} /> : null}

          {hasDriver && (
            <View style={s.driverCard}>
              <View style={s.avatar}><Text style={s.avatarTxt}>{initial}</Text></View>
              <View style={{ flex: 1 }}>
                <Text style={s.name}>{ride.driverName}</Text>
                <View style={s.ratingRow}>
                  {ride.driverRating ? (
                    <View style={s.ratingChip}>
                      <Text style={s.ratingStar}>★</Text>
                      <Text style={s.ratingNum}>{Number(ride.driverRating).toFixed(1)}</Text>
                    </View>
                  ) : (
                    <View style={[s.ratingChip, { backgroundColor: C.fill }]}>
                      <Text style={s.ratingNew}>{t('newDriver')}</Text>
                    </View>
                  )}
                  <Muted>
                    {[
                      ride.driverRatingCount > 0 ? (ride.driverRatingCount === 1 ? t('oneRating') : t('ratingsCount').replace('{n}', ride.driverRatingCount)) : null,
                      ride.driverTrips > 0 ? (ride.driverTrips === 1 ? t('oneTrip') : t('tripsCount').replace('{n}', ride.driverTrips)) : null,
                    ].filter(Boolean).join(' · ')}
                  </Muted>
                </View>
                <Muted>{[ride.vehicleLabel, ride.vehicleModel].filter(Boolean).join(' · ')}</Muted>
              </View>
              <View style={{ alignItems: 'flex-end', gap: 6 }}>
                <Plate>{ride.vehicleNumber}</Plate>
              </View>
            </View>
          )}

          {hasDriver && (
            <View style={s.actions}>
              <Pressable onPress={() => call(ride.driverPhone)} style={s.callBtn} accessibilityLabel={t('call')}>
                <Text style={s.callGlyph}>📞</Text>
                <Text style={s.callTxt}>{t('call')}</Text>
              </Pressable>
              {canCancel && (
                <Pressable onPress={cancel} style={[s.callBtn, { backgroundColor: '#FBEDEC' }]} accessibilityLabel={t('cancel')}>
                  <Text style={[s.callTxt, { color: C.alert }]}>{t('cancel')}</Text>
                </Pressable>
              )}
            </View>
          )}

          {['requested', 'assigned', 'arrived', 'started'].includes(ride.status) && (
            <View style={{ marginTop: 14, gap: 8 }}>
              <Pressable onPress={shareTrip} style={s.shareBtn} accessibilityLabel={t('shareTrip')}>
                <Text style={s.shareGlyph}>🔗</Text>
                <Text style={s.shareTxt}>{t('shareTrip')}</Text>
              </Pressable>
              {sharing && (
                <View style={s.sharingRow}>
                  <Muted style={{ flex: 1 }}>{t('sharingOn')}</Muted>
                  <Pressable onPress={stopSharing} hitSlop={8}>
                    <Text style={s.stopTxt}>{t('stopSharing')}</Text>
                  </Pressable>
                </View>
              )}
            </View>
          )}

          {showOtp && (
            <View style={s.otpBox}>
              <Muted style={{ marginBottom: 8, fontWeight: '600' }}>{t('tripOtp')}</Muted>
              <View style={s.otpRow}>
                {String(ride.startOtp || '').split('').map((d, i) => (
                  <View key={i} style={s.otpDigit}><Text style={s.otpTxt}>{d}</Text></View>
                ))}
              </View>
            </View>
          )}

          {ride.status === 'completed' && (
            <View style={s.doneCard}>
              <Muted>{t('totalFare')}</Muted>
              <Text style={s.bigFare}>{inr(ride.fareFinal ?? ride.fareEstimate)}</Text>
              {!ride.rating && (
                <>
                  <Muted style={{ marginTop: 14 }}>{t('rateDriver')}</Muted>
                  <View style={s.stars}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <Pressable key={n} onPress={() => setStars(n)} hitSlop={6} accessibilityLabel={`${n}`}>
                        <Text style={[s.star, n <= stars && { color: C.plate }]}>★</Text>
                      </Pressable>
                    ))}
                  </View>
                </>
              )}
            </View>
          )}

          {ride.status !== 'completed' && (
            <View style={s.routeCard}>
              <View style={s.timeline}>
                <View style={s.tlDot} />
                <View style={s.tlLine} />
                <View style={s.tlSq} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.addr} numberOfLines={2}>{ride.pickupAddress}</Text>
                <View style={s.rDiv} />
                <Text style={s.addr} numberOfLines={2}>{ride.dropAddress}</Text>
              </View>
              <Text style={s.fare}>{inr(ride.fareEstimate)}</Text>
            </View>
          )}
        </ScrollView>

        <View style={{ marginTop: 12, gap: 8 }}>
          {ride.status === 'completed' && !ride.rating && (
            <Button kind="primary" title={t('submit')} onPress={rate} busy={busy} disabled={!stars} />
          )}
          {(ride.status === 'completed' || ride.status === 'cancelled') && (
            <Button kind={ride.rating || ride.status === 'cancelled' ? 'primary' : 'ghost'} title={ride.status === 'completed' && !ride.rating ? t('skip') : t('done')} onPress={dismissRide} />
          )}
          {canCancel && !hasDriver && <Button kind="danger" title={t('cancel')} onPress={cancel} />}
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: '#fff', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 16, paddingTop: 8, shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 10, shadowOffset: { width: 0, height: -2 }, elevation: 12 },
  handle: { alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: '#D9D9D9', marginBottom: 12 },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  headline: { fontSize: 22, fontWeight: '800', color: C.ink },
  etaPill: { backgroundColor: C.ink, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 6, alignItems: 'center' },
  etaNum: { color: '#fff', fontSize: 22, fontWeight: '800', lineHeight: 26 },
  etaUnit: { color: '#fff', fontSize: 11, fontWeight: '600' },
  searching: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 14, backgroundColor: C.fill, borderRadius: 14, padding: 14 },
  driverCard: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 16, paddingTop: 14, borderTopWidth: 1, borderTopColor: C.line },
  avatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: C.plate, alignItems: 'center', justifyContent: 'center' },
  avatarTxt: { fontSize: 22, fontWeight: '800', color: C.plateInk },
  name: { fontSize: 18, fontWeight: '800', color: C.ink },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2, marginBottom: 2 },
  ratingChip: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: '#FFF3C4', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  ratingStar: { fontSize: 13, color: '#B7860B' },
  ratingNum: { fontSize: 14, fontWeight: '800', color: C.ink },
  ratingNew: { fontSize: 12, fontWeight: '700', color: C.ink2 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 14 },
  callBtn: { flex: 1, minHeight: 48, borderRadius: 24, backgroundColor: C.fill, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  callGlyph: { fontSize: 16 },
  callTxt: { fontSize: 16, fontWeight: '700', color: C.ink },
  shareBtn: { minHeight: 48, borderRadius: 24, backgroundColor: C.fill, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  shareGlyph: { fontSize: 16 },
  shareTxt: { fontSize: 16, fontWeight: '700', color: C.ink },
  sharingRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  stopTxt: { color: C.alert, fontWeight: '800', fontSize: 14 },
  otpBox: { marginTop: 16, backgroundColor: C.fill, borderRadius: 14, padding: 14 },
  otpRow: { flexDirection: 'row', gap: 10 },
  otpDigit: { width: 52, height: 60, borderRadius: 12, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  otpTxt: { fontSize: 30, fontWeight: '800', color: C.ink },
  routeCard: { flexDirection: 'row', gap: 12, marginTop: 16, paddingTop: 14, borderTopWidth: 1, borderTopColor: C.line },
  timeline: { alignItems: 'center', paddingVertical: 4 },
  tlDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: C.green },
  tlLine: { width: 2, flex: 1, backgroundColor: '#C8C8C8', marginVertical: 3 },
  tlSq: { width: 10, height: 10, backgroundColor: C.ink },
  addr: { fontSize: 15, color: C.ink, fontWeight: '600' },
  rDiv: { height: 1, backgroundColor: '#E8E8E8', marginVertical: 10 },
  fare: { fontSize: 20, fontWeight: '800', color: C.ink, alignSelf: 'center' },
  doneCard: { marginTop: 14, backgroundColor: C.fill, borderRadius: 16, padding: 16 },
  bigFare: { fontSize: 40, fontWeight: '800', color: C.ink },
  stars: { flexDirection: 'row', gap: 6, marginTop: 6 },
  star: { fontSize: 40, color: '#D5D5D5' },
});
