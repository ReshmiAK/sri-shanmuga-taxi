import React, { useCallback, useEffect, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { api } from '../api';
import { useSession } from '../session';
import { C } from '../theme';
import { Button, Card, Field, Muted, Plate } from '../components/ui';
import { DocRows } from '../admin/kit';

// Shown on the Drive tab until the manager approves the driver. A new driver adds their licence details,
// uploads their photo and licence, and sends the application. The office then gives them a company
// vehicle (with its RC and insurance) and approves or rejects them.
export function Application() {
  const { t, setUser } = useSession();
  const [app, setApp] = useState(null);
  const [licenceNo, setLicenceNo] = useState('');
  const [licenceExpiry, setLicenceExpiry] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const a = await api.get('/driver/application');
      setApp(a);
      return a;
    } catch (e) {
      Alert.alert('', e.message);
      return null;
    }
  }, []);

  useEffect(() => {
    load().then((a) => {
      if (!a) return;
      setLicenceNo(a.licenceNo || '');
      setLicenceExpiry(a.licenceExpiry || '');
    });
  }, [load]);

  async function send() {
    setBusy(true);
    try {
      await api.patch('/driver/application', { licenceNo: licenceNo.trim(), licenceExpiry: licenceExpiry.trim() });
      await api.post('/driver/application/submit', {});
      setUser(await api.get('/me'));
      await load();
    } catch (e) {
      Alert.alert('', e.message);
    } finally {
      setBusy(false);
    }
  }

  if (!app) return null;
  const status = app.reviewStatus;
  const sent = status === 'pending' && !!app.submittedAt;
  const head = {
    pending: sent ? [t('appWaiting'), t('appWaitingHelp')] : [t('appTitle'), t('appHelp')],
    rejected: [t('rejectedTitle'), t('rejectedHelp')],
    suspended: [t('suspendedTitle'), t('suspendedHelp')],
  }[status] || [t('appTitle'), t('appHelp')];

  const docText = {
    working: t('docWorking'), uploaded: t('docUploaded'), missing: t('docMissing'), view: t('docView'),
    replace: t('docReplace'), upload: t('docUpload'), camera: t('takePhoto'), gallery: t('chooseGallery'),
    file: t('chooseFile'), cancel: t('docCancel'), help: t('docPickHelp'),
  };
  const docs = [
    { kind: 'photo', label: t('docPhoto') },
    { kind: 'licence', label: t('docLicence') },
  ];

  return (
    <View style={{ gap: 12 }}>
      <Card style={[s.banner, sent && s.bannerSent, status === 'rejected' && s.bannerBad]}>
        <Text style={s.bannerTitle}>{head[0]}</Text>
        <Muted>{head[1]}</Muted>
        {status === 'rejected' && app.rejectReason ? <Muted style={{ marginTop: 4 }}>{t('reason')}: {app.rejectReason}</Muted> : null}
      </Card>

      <Field label={t('licenceNo')} value={licenceNo} onChangeText={setLicenceNo} autoCapitalize="characters" maxLength={40} />
      <Field label={t('licenceExpiry')} value={licenceExpiry} onChangeText={setLicenceExpiry} placeholder="2030-12-31" maxLength={10} keyboardType="numbers-and-punctuation" />

      <DocRows docs={docs} has={app.documents || []} pathFor={(d) => `/driver/documents/${d.kind}`} onChanged={load} text={docText} />

      <Card style={s.vehicle}>
        <Muted style={{ flex: 1 }}>{app.vehicleNumber ? t('vehicle') : t('vehicleNote')}</Muted>
        {app.vehicleNumber ? <Plate>{app.vehicleNumber}</Plate> : null}
      </Card>

      <Button
        kind="plate"
        title={sent ? t('sendAgain') : status === 'pending' ? t('sendApplication') : t('sendAgain')}
        onPress={send}
        busy={busy}
        disabled={!licenceNo.trim() || licenceExpiry.trim().length < 10}
      />
    </View>
  );
}

const s = StyleSheet.create({
  banner: { backgroundColor: '#FFF7E0', borderColor: '#F0D58A', gap: 4 },
  bannerSent: { backgroundColor: '#E6F4EC', borderColor: '#B7DEC8' },
  bannerBad: { backgroundColor: '#FBEDEC', borderColor: '#F0C4C0' },
  bannerTitle: { fontSize: 17, fontWeight: '800', color: C.ink },
  vehicle: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: C.fill, borderColor: C.fill },
});
