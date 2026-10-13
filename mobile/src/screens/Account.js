import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '../api';
import { useSession } from '../session';
import { C, inr, stamp } from '../theme';
import { Button, Card, Chip, Muted, Plate } from '../components/ui';

// Customer trip history.
export function Trips() {
  const { t } = useSession();
  const insets = useSafeAreaInsets();
  const [trips, setTrips] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    api.get('/rides').then(setTrips).catch((e) => setErr(e.message));
  }, []);

  const label = (r) => ({ completed: inr(r.fareFinal), cancelled: t('cancelled'), scheduled: t('scheduledFor'), requested: t('finding'), assigned: t('driverOnWay'), arrived: t('driverArrived'), started: t('onTrip') })[r.status];

  return (
    <ScrollView style={{ flex: 1, backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, paddingTop: insets.top + 16, gap: 12 }}>
      <Text style={s.title}>{t('trips')}</Text>
      {err ? <Text style={{ color: C.alert }}>{err}</Text> : null}
      {trips && trips.length === 0 && <Muted>{t('noTrips')}</Muted>}
      {trips?.map((r) => (
        <Card key={r.id} style={{ gap: 4 }}>
          <View style={s.row}>
            <Text style={[s.name, { flex: 1 }]} numberOfLines={1}>{r.dropAddress}</Text>
            <Text style={s.fare}>{label(r)}</Text>
          </View>
          <Muted numberOfLines={1}>{r.pickupAddress}</Muted>
          <Muted>
            {r.status === 'scheduled' ? stamp(r.scheduledAt) : stamp(r.createdAt)}
            {r.driverName ? ` · ${r.driverName}` : ''}
          </Muted>
          {r.vehicleNumber ? <Plate>{r.vehicleNumber}</Plate> : null}
        </Card>
      ))}
    </ScrollView>
  );
}

export function Account() {
  const { t, user, lang, setLang, logout } = useSession();
  const insets = useSafeAreaInsets();
  return (
    <ScrollView style={{ flex: 1, backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, paddingTop: insets.top + 16, gap: 14 }}>
      <Text style={s.title}>{t('account')}</Text>
      <Card style={{ gap: 4 }}>
        <Text style={s.name}>{user.name}</Text>
        <Muted>{user.phone}</Muted>
        {user.driver ? (
          <View style={{ marginTop: 6, gap: 4 }}>
            <Plate>{user.driver.vehicleNumber}</Plate>
            <Muted>{user.driver.vehicleModel || ''}</Muted>
          </View>
        ) : null}
      </Card>
      <View>
        <Muted style={{ marginBottom: 8 }}>{t('language')}</Muted>
        <View style={s.row}>
          <Chip label="English" on={lang === 'en'} onPress={() => setLang('en')} />
          <Chip label="தமிழ்" on={lang === 'ta'} onPress={() => setLang('ta')} />
        </View>
      </View>
      <Button kind="danger" title={t('logout')} onPress={logout} />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  title: { fontSize: 22, fontWeight: '800', color: C.ink },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  name: { fontSize: 17, fontWeight: '700', color: C.ink },
  fare: { fontSize: 16, fontWeight: '800', color: C.ink },
});
