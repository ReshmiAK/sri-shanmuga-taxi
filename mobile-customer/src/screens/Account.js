import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '../api';
import { useSession } from '../session';
import { C, inr, stamp } from '../theme';
import { Button, Muted, Plate, Seg } from '../components/ui';
import { DeleteAccount } from '../components/DeleteAccount';

// Status pill colours: finished trips are calm, cancelled ones are red, live ones are dark.
const TONE = {
  completed: { bg: '#E6F4EC', fg: C.green },
  cancelled: { bg: '#FBEDEC', fg: C.alert },
  scheduled: { bg: C.fill, fg: C.ink2 },
};

// Customer trip history.
export function Trips({ onRepeat }) {
  const { t, ride, setRepeatDrop } = useSession();
  const insets = useSafeAreaInsets();
  const [trips, setTrips] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    api.get('/rides').then(setTrips).catch((e) => setErr(e.message));
  }, []);

  const status = (r) =>
    ({ completed: t('completed'), cancelled: t('cancelled'), scheduled: t('scheduledFor'), requested: t('finding'), assigned: t('driverOnWay'), arrived: t('driverArrived'), started: t('onTrip') })[r.status] || r.status;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, paddingTop: insets.top + 16, gap: 12 }}>
      <Text style={s.title}>{t('trips')}</Text>
      {err ? <Text style={{ color: C.alert }}>{err}</Text> : null}
      {trips && trips.length === 0 && <Muted>{t('noTrips')}</Muted>}
      {trips?.map((r) => {
        const tone = TONE[r.status] || { bg: C.ink, fg: '#fff' };
        return (
          <View key={r.id} style={s.trip}>
            <View style={s.tripTop}>
              <Text style={s.when}>{r.status === 'scheduled' ? stamp(r.scheduledAt) : stamp(r.createdAt)}</Text>
              <View style={[s.pill, { backgroundColor: tone.bg }]}>
                <Text style={[s.pillText, { color: tone.fg }]}>{status(r)}</Text>
              </View>
            </View>
            <View style={s.route}>
              <View style={s.timeline}>
                <View style={s.tlDot} />
                <View style={s.tlLine} />
                <View style={s.tlSq} />
              </View>
              <View style={{ flex: 1 }}>
                <Text numberOfLines={1} style={s.addr}>{r.pickupAddress}</Text>
                <View style={s.rDiv} />
                <Text numberOfLines={1} style={s.addr}>{r.dropAddress}</Text>
              </View>
            </View>
            <View style={s.tripBottom}>
              <View style={{ flex: 1, gap: 4 }}>
                {r.driverName ? <Muted>{r.driverName}</Muted> : null}
                {r.vehicleNumber ? <Plate>{r.vehicleNumber}</Plate> : null}
              </View>
              <Text style={s.fare}>{inr(r.status === 'completed' ? r.fareFinal : r.fareEstimate)}</Text>
            </View>
            {r.dropLat != null && !ride && !['requested', 'assigned', 'arrived', 'started'].includes(r.status) && (
              <Button
                title={t('bookAgain')}
                onPress={() => {
                  setRepeatDrop({ lat: r.dropLat, lng: r.dropLng, address: r.dropAddress });
                  onRepeat?.();
                }}
              />
            )}
          </View>
        );
      })}
    </ScrollView>
  );
}

export function Account() {
  const { t, user, lang, setLang, logout } = useSession();
  const insets = useSafeAreaInsets();
  const [deleting, setDeleting] = useState(false);
  const canDelete = user.role === 'customer' || user.role === 'driver';
  const initial = (user.name || user.phone || '?').trim().charAt(0).toUpperCase();
  return (
    <ScrollView style={{ flex: 1, backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, paddingTop: insets.top + 16, gap: 18 }}>
      <Text style={s.title}>{t('account')}</Text>
      <View style={s.profile}>
        <View style={s.avatar}><Text style={s.avatarTxt}>{initial}</Text></View>
        <View style={{ flex: 1 }}>
          <Text style={s.name}>{user.name || user.phone}</Text>
          <Muted>{user.phone}</Muted>
        </View>
      </View>
      <View>
        <Muted style={{ marginBottom: 8, fontWeight: '600' }}>{t('language')}</Muted>
        <Seg value={lang} onChange={setLang} options={[{ value: 'en', label: 'English' }, { value: 'ta', label: 'தமிழ்' }]} />
      </View>
      <Button kind="danger" title={t('logout')} onPress={logout} />
      {canDelete ? (
        <View style={s.dangerBox}>
          <Text style={s.dangerTitle}>{t('deleteAccount')}</Text>
          <Muted>{t('deleteHint')}</Muted>
          <Button kind="solidDanger" title={t('deleteAccount')} onPress={() => setDeleting(true)} />
        </View>
      ) : null}
      {deleting ? <DeleteAccount onClose={() => setDeleting(false)} /> : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  dangerBox: { borderWidth: 2, borderColor: C.alert, borderRadius: 16, padding: 16, gap: 10, marginTop: 24, backgroundColor: '#fff' },
  dangerTitle: { fontSize: 18, fontWeight: '800', color: C.alert },
  title: { fontSize: 26, fontWeight: '800', color: C.ink },
  name: { fontSize: 18, fontWeight: '800', color: C.ink },
  fare: { fontSize: 18, fontWeight: '800', color: C.ink },
  trip: { backgroundColor: '#fff', borderRadius: 16, borderWidth: 1, borderColor: C.line, padding: 14, gap: 12 },
  tripTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  when: { fontSize: 13, color: C.muted, fontWeight: '600' },
  pill: { borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4 },
  pillText: { fontSize: 12, fontWeight: '800' },
  route: { flexDirection: 'row', gap: 12 },
  timeline: { alignItems: 'center', paddingVertical: 4 },
  tlDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: C.green },
  tlLine: { width: 2, flex: 1, backgroundColor: '#C8C8C8', marginVertical: 3 },
  tlSq: { width: 10, height: 10, backgroundColor: C.ink },
  addr: { fontSize: 15, fontWeight: '600', color: C.ink },
  rDiv: { height: 1, backgroundColor: '#ECECEC', marginVertical: 9 },
  tripBottom: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  profile: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  avatar: { width: 60, height: 60, borderRadius: 30, backgroundColor: C.plate, alignItems: 'center', justifyContent: 'center' },
  avatarTxt: { fontSize: 26, fontWeight: '800', color: C.plateInk },
});
