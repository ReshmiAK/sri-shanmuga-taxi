import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Image, StyleSheet, Text, View } from 'react-native';
import { API_URL } from '../config';
import { api, authHeader } from '../api';
import { useSession } from '../session';
import { C, inr } from '../theme';
import { Button, Muted } from './ui';

// Shown while a ride is still looking for a driver: the free drivers nearby, with enough of a profile
// to choose from. Asking one sends the ride to them alone for a short while.
export function DriverSuggestions({ ride }) {
  const { t } = useSession();
  const [list, setList] = useState(null);
  const [asked, setAsked] = useState(null); // { id, firstName, until }
  const [busyId, setBusyId] = useState(null);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      setList(await api.get(`/rides/${ride.id}/drivers`));
    } catch {}
  }, [ride.id]);

  useEffect(() => {
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [load]);

  useEffect(() => {
    if (!asked) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [asked]);

  const waiting = asked && now < asked.until;
  const secondsLeft = waiting ? Math.ceil((asked.until - now) / 1000) : 0;

  async function ask(d) {
    setBusyId(d.id);
    try {
      const r = await api.post(`/rides/${ride.id}/request-driver`, { driverId: d.id });
      setNow(Date.now());
      setAsked({ id: d.id, firstName: d.firstName, until: Date.now() + r.expiresInSec * 1000 });
    } catch (e) {
      Alert.alert('', e.message);
      load();
    } finally {
      setBusyId(null);
    }
  }

  if (!list || list.length === 0) return null;
  return (
    <View style={s.wrap}>
      <Text style={s.title}>{t('availableDrivers')}</Text>
      <Muted style={{ marginBottom: 8 }}>{t('chooseDriverHelp')}</Muted>
      {waiting ? <Muted style={s.asked}>{t('driverAsked').replace('{name}', asked.firstName).replace('{n}', secondsLeft)}</Muted> : null}
      {list.map((d) => (
        <View key={d.id} style={s.card}>
          <Avatar d={d} rideId={ride.id} />
          <View style={{ flex: 1, gap: 2 }}>
            <View style={s.nameRow}>
              <Text style={s.name} numberOfLines={1}>{d.firstName}</Text>
              {d.rating ? (
                <View style={s.chip}><Text style={s.star}>★</Text><Text style={s.num}>{d.rating.toFixed(1)}</Text></View>
              ) : (
                <View style={[s.chip, { backgroundColor: C.fill }]}><Text style={s.newTxt}>{t('newDriver')}</Text></View>
              )}
            </View>
            <Muted numberOfLines={1}>{[d.vehicleModel, d.vehicleLabel, t('seatsN').replace('{n}', d.seats)].filter(Boolean).join(' · ')}</Muted>
            <Muted>{t('minAway').replace('{n}', d.etaMin)} · {d.km} km · {t('tripsDone').replace('{n}', d.trips)}</Muted>
          </View>
          <View style={{ alignItems: 'flex-end', gap: 6 }}>
            <Text style={s.fare}>{inr(d.fare)}</Text>
            <Button
              kind="plate"
              title={waiting && asked.id === d.id ? t('requested') : t('requestDriver')}
              onPress={() => ask(d)}
              busy={busyId === d.id}
              disabled={waiting}
              style={s.btn}
            />
          </View>
        </View>
      ))}
    </View>
  );
}

// The driver's photo when they have one, otherwise their first letter.
function Avatar({ d, rideId }) {
  const [failed, setFailed] = useState(false);
  if (d.hasPhoto && !failed) {
    return (
      <Image
        source={{ uri: `${API_URL}/api/rides/${rideId}/drivers/${d.id}/photo`, headers: authHeader() }}
        style={s.avatar}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <View style={[s.avatar, s.avatarLetter]}>
      <Text style={s.avatarTxt}>{d.firstName.charAt(0).toUpperCase()}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginTop: 16, paddingTop: 14, borderTopWidth: 1, borderTopColor: C.line },
  title: { fontSize: 17, fontWeight: '800', color: C.ink, marginBottom: 2 },
  asked: { color: C.green, fontWeight: '700', marginBottom: 8 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#fff', borderRadius: 16, borderWidth: 1, borderColor: C.line, padding: 12, marginBottom: 10 },
  avatar: { width: 56, height: 56, borderRadius: 28, backgroundColor: C.fill },
  avatarLetter: { backgroundColor: C.plate, alignItems: 'center', justifyContent: 'center' },
  avatarTxt: { fontSize: 22, fontWeight: '800', color: C.plateInk },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { flexShrink: 1, fontSize: 16, fontWeight: '800', color: C.ink },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: '#FFF3C4', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  star: { fontSize: 12, color: '#B7860B' },
  num: { fontSize: 13, fontWeight: '800', color: C.ink },
  newTxt: { fontSize: 11, fontWeight: '700', color: C.ink2 },
  fare: { fontSize: 16, fontWeight: '800', color: C.ink },
  btn: { minHeight: 38, paddingHorizontal: 12, borderRadius: 10 },
});
