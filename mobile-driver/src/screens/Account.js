import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '../session';
import { C } from '../theme';
import { Button, Muted, Plate, Seg } from '../components/ui';
import { DeleteAccount } from '../components/DeleteAccount';

export function Account({ embedded }) {
  const { t, user, lang, setLang, logout } = useSession();
  const insets = useSafeAreaInsets();
  const [deleting, setDeleting] = useState(false);
  const canDelete = user.role === 'customer' || user.role === 'driver';
  const initial = (user.name || user.phone || '?').trim().charAt(0).toUpperCase();
  const body = (
    <>
      {embedded ? null : <Text style={s.title}>{t('account')}</Text>}
      <View style={s.profile}>
        <View style={s.avatar}><Text style={s.avatarTxt}>{initial}</Text></View>
        <View style={{ flex: 1 }}>
          <Text style={s.name}>{user.name || user.phone}</Text>
          <Muted>{user.role === 'admin' ? `${user.phone} · Manager` : user.phone}</Muted>
        </View>
      </View>
      {user.driver?.vehicleNumber ? (
        <View style={s.vehicle}>
          <View style={{ flex: 1 }}>
            <Muted>{t('vehicle')}</Muted>
            <Text style={s.model}>{user.driver.vehicleModel || user.driver.vehicleType}</Text>
          </View>
          <Plate>{user.driver.vehicleNumber}</Plate>
        </View>
      ) : null}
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
    </>
  );
  if (embedded) return <View style={{ gap: 18 }}>{body}</View>;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, paddingTop: insets.top + 16, gap: 18 }}>
      {body}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  dangerBox: { borderWidth: 2, borderColor: C.alert, borderRadius: 16, padding: 16, gap: 10, marginTop: 24, backgroundColor: '#fff' },
  dangerTitle: { fontSize: 18, fontWeight: '800', color: C.alert },
  title: { fontSize: 26, fontWeight: '800', color: C.ink },
  name: { fontSize: 18, fontWeight: '800', color: C.ink },
  profile: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  avatar: { width: 60, height: 60, borderRadius: 30, backgroundColor: C.plate, alignItems: 'center', justifyContent: 'center' },
  avatarTxt: { fontSize: 26, fontWeight: '800', color: C.plateInk },
  vehicle: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: C.fill, borderRadius: 16, padding: 14 },
  model: { fontSize: 17, fontWeight: '800', color: C.ink, marginTop: 2 },
});
