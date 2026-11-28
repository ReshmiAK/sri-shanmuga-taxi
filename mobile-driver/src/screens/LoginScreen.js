import React, { useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api } from '../api';
import { useSession } from '../session';
import { Button, Chip, Field, Muted, Plate } from '../components/ui';
import { C } from '../theme';
import { ServerAddress } from '../components/ServerAddress';

export function LoginScreen() {
  const { t, lang, setLang, login } = useSession();
  const [staff, setStaff] = useState(false); // office staff sign in with a password, drivers with an OTP
  const [step, setStep] = useState('phone'); // phone | otp
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [registering, setRegistering] = useState(false); // a new driver applying
  const [name, setName] = useState('');
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return undefined;
    const id = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);

  async function sendOtp() {
    setBusy(true);
    try {
      const r = await api.post('/auth/send-otp', { phone });
      setStep('otp');
      setWait(30);
      if (r.devOtp) Alert.alert('Development mode', `OTP: ${r.devOtp}`);
    } catch (e) {
      Alert.alert('', e.message);
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    setBusy(true);
    try {
      const r = await api.post('/auth/verify-otp', { phone, otp, app: 'driver', ...(registering ? { register: true, name: name.trim() } : {}) });
      await login(r.token, r.user);
    } catch (e) {
      Alert.alert('', e.message);
    } finally {
      setBusy(false);
    }
  }

  async function signIn() {
    setBusy(true);
    try {
      const r = await api.post('/auth/admin-login', { phone, password, app: 'driver' });
      await login(r.token, r.user);
    } catch (e) {
      Alert.alert('', e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: C.ink }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={s.wrap} keyboardShouldPersistTaps="handled">
          <View style={s.hero}>
            <Plate big>TN 29</Plate>
            <Text style={s.title}>{t('appName')}</Text>
            <Text style={s.tag}>{t('tagline')}</Text>
          </View>
          <View style={s.sheet}>
            <View style={{ flexDirection: 'row', marginBottom: 6 }}>
              <Chip label="English" on={lang === 'en'} onPress={() => setLang('en')} />
              <Chip label="தமிழ்" on={lang === 'ta'} onPress={() => setLang('ta')} />
            </View>
            {staff ? (
              <>
                <Field label={t('phone')} value={phone} onChangeText={setPhone} keyboardType="phone-pad" maxLength={13} placeholder="98765 43210" autoComplete="tel" />
                <Field label={t('password')} value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoComplete="password" />
                <Button title={t('signIn')} onPress={signIn} busy={busy} disabled={phone.replace(/\D/g, '').length < 10 || !password} />
              </>
            ) : step === 'phone' ? (
              <>
                {registering ? <Field label={t('fullName')} value={name} onChangeText={setName} maxLength={80} autoComplete="name" /> : null}
                <Field label={t('phone')} value={phone} onChangeText={setPhone} keyboardType="phone-pad" maxLength={13} placeholder="98765 43210" autoComplete="tel" />
                <Button title={t('sendOtp')} onPress={sendOtp} busy={busy} disabled={phone.replace(/\D/g, '').length < 10 || (registering && name.trim().length < 2)} />
              </>
            ) : (
              <>
                <Muted style={{ marginBottom: 8 }}>
                  {t('otpSentTo')} {phone}
                </Muted>
                <Field label={t('otp')} value={otp} onChangeText={setOtp} keyboardType="number-pad" maxLength={6} autoComplete="sms-otp" textContentType="oneTimeCode" style={{ marginBottom: 12 }} />
                <Button title={t('verify')} onPress={verify} busy={busy} disabled={otp.length !== 6} />
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 }}>
                  <Button kind="ghost" title={t('changeNumber')} onPress={() => { setStep('phone'); setOtp(''); }} />
                  <Button kind="ghost" title={wait > 0 ? `${t('resend')} (${wait})` : t('resend')} disabled={wait > 0} onPress={sendOtp} />
                </View>
              </>
            )}
            {!staff && step === 'phone' ? (
              <Button kind="ghost" title={registering ? t('backToLogin') : t('registerLink')} onPress={() => setRegistering(!registering)} style={{ marginTop: 4 }} />
            ) : null}
            <Button kind="ghost" title={staff ? t('driverLogin') : t('staffLogin')} onPress={() => { setStaff(!staff); setStep('phone'); setOtp(''); setPassword(''); }} style={{ marginTop: 8 }} />
            <ServerAddress />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  wrap: { flexGrow: 1, justifyContent: 'space-between' },
  hero: { padding: 28, paddingTop: 56, gap: 12 },
  title: { color: '#fff', fontSize: 28, fontWeight: '800' },
  tag: { color: '#b9c2d0', fontSize: 16 },
  sheet: { backgroundColor: C.bg, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, paddingBottom: 32 },
});
