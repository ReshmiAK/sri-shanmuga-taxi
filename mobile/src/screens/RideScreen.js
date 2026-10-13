import React, { useEffect, useRef, useState } from 'react';
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LiveMap } from '../components/LiveMap';
import { api } from '../api';
import { useSession } from '../session';
import { useRoutePath } from '../useRoutePath';
import { OFFICE_PHONE, SERVICE_CENTER } from '../config';
import { C, inr } from '../theme';
import { Button, Card, Muted, Plate } from '../components/ui';

const call = (n) => Linking.openURL(`tel:${n}`);

export function RideScreen() {
  const { t, ride, setRide, driverPos, dismissRide } = useSession();
  const insets = useSafeAreaInsets();
  const mapRef = useRef(null);
  const [stars, setStars] = useState(0);
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false); // waiting a while for a driver

  const live = driverPos && driverPos.rideId === ride.id ? { latitude: driverPos.lat, longitude: driverPos.lng } : null;
  const known = ride.driverLat != null ? { latitude: ride.driverLat, longitude: ride.driverLng } : null;
  const driverAt = live || known;

  useEffect(() => {
    if (ride.status !== 'requested') return setSlow(false);
    const id = setTimeout(() => setSlow(true), 60000);
    return () => clearTimeout(id);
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

  return (
    <View style={{ flex: 1 }}>
      <LiveMap ref={mapRef} markers={markers} route={['requested', 'assigned', 'arrived', 'started'].includes(ride.status) ? path?.points : null} />

      <View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 12) + 8 }]}>
        <ScrollView style={{ maxHeight: 420 }} showsVerticalScrollIndicator={false}>
          <Text style={s.headline}>{headline}</Text>
          {eta && <Muted style={{ marginTop: 2 }}>{t(eta.key).replace('{n}', eta.min)}</Muted>}

          {ride.status === 'requested' && (
            <>
              <Muted style={{ marginTop: 4 }}>{t('findingHelp')}</Muted>
              {slow && <Button kind="plate" title={t('callOffice')} onPress={() => call(OFFICE_PHONE)} style={{ marginTop: 12 }} />}
            </>
          )}

          {(ride.status === 'assigned' || ride.status === 'arrived') && (
            <Card style={s.otpCard}>
              <Text style={s.otp}>{ride.startOtp}</Text>
              <Muted style={{ flex: 1 }}>{t('tripOtp')}</Muted>
            </Card>
          )}

          {hasDriver && (
            <Card style={{ marginTop: 12 }}>
              <View style={s.row}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={s.name}>{ride.driverName}</Text>
                  <Plate>{ride.vehicleNumber}</Plate>
                  <Muted>
                    {[ride.vehicleLabel, ride.vehicleModel].filter(Boolean).join(' · ')}
                    {ride.driverRating ? `  ★ ${ride.driverRating}` : ''}
                  </Muted>
                </View>
                <Button title={t('call')} onPress={() => call(ride.driverPhone)} kind="plate" style={{ minWidth: 92 }} />
              </View>
            </Card>
          )}

          {ride.status === 'completed' && (
            <Card style={{ marginTop: 12 }}>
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
            </Card>
          )}

          {ride.status !== 'completed' && (
            <View style={{ marginTop: 12, gap: 4 }}>
              <Muted>{t('pickup')}</Muted>
              <Text style={s.addr} numberOfLines={2}>{ride.pickupAddress}</Text>
              <Muted style={{ marginTop: 6 }}>{t('drop')}</Muted>
              <Text style={s.addr} numberOfLines={2}>{ride.dropAddress}</Text>
              <Text style={s.fare}>{inr(ride.fareEstimate)}</Text>
            </View>
          )}
        </ScrollView>

        <View style={{ marginTop: 12, gap: 8 }}>
          {ride.status === 'completed' && !ride.rating && (
            <Button kind="plate" title={t('submit')} onPress={rate} busy={busy} disabled={!stars} />
          )}
          {(ride.status === 'completed' || ride.status === 'cancelled') && (
            <Button kind={ride.rating || ride.status === 'cancelled' ? 'primary' : 'ghost'} title={ride.status === 'completed' && !ride.rating ? t('skip') : t('done')} onPress={dismissRide} />
          )}
          {canCancel && <Button kind="danger" title={t('cancel')} onPress={cancel} />}
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: C.bg, borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 16, borderTopWidth: 1, borderColor: C.line },
  headline: { fontSize: 22, fontWeight: '800', color: C.ink },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  name: { fontSize: 18, fontWeight: '700', color: C.ink },
  otpCard: { marginTop: 12, flexDirection: 'row', alignItems: 'center', gap: 14 },
  otp: { fontSize: 34, fontWeight: '800', letterSpacing: 8, color: C.ink },
  addr: { fontSize: 15, color: C.ink, fontWeight: '500' },
  fare: { fontSize: 20, fontWeight: '800', color: C.ink, marginTop: 8 },
  bigFare: { fontSize: 36, fontWeight: '800', color: C.ink },
  stars: { flexDirection: 'row', gap: 6, marginTop: 6 },
  star: { fontSize: 40, color: C.line },
});
