import React, { useState } from 'react';
import { Alert, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api } from '../api';
import { useSession } from '../session';
import { C } from '../theme';
import { Button, Field, Muted } from './ui';

// "Delete my account". It says what goes and what stays, sends a code to the person's own number (so only
// the owner of the SIM can do it), and deletes once the code is entered. The same two server calls back the
// public page that the Play Store links to.
export function DeleteAccount({ onClose }) {
  const { t, user, logout } = useSession();
  const [step, setStep] = useState('info'); // info | code
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const isDriver = user.role === 'driver';

  async function sendCode() {
    setBusy(true);
    try {
      const r = await api.post('/auth/delete-account/send-otp', { phone: user.phone });
      setStep('code');
      if (r.devOtp) Alert.alert('Development mode', `OTP: ${r.devOtp}`);
    } catch (e) {
      Alert.alert('', e.message);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    setBusy(true);
    try {
      await api.post('/auth/delete-account', { phone: user.phone, otp });
      Alert.alert('', t('deleteDone'));
      await logout(); // the account is gone, so this screen goes with it
    } catch (e) {
      Alert.alert('', e.message);
      setBusy(false);
    }
  }

  return (
    <Modal animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView contentContainerStyle={s.wrap} keyboardShouldPersistTaps="handled">
            <Text style={s.title}>{t('deleteTitle')}</Text>
            <Text style={s.body}>{isDriver ? t('deleteWhatDriver') : t('deleteWhatCustomer')}</Text>

            {step === 'info' ? (
              <Button kind="danger" title={t('deleteSendCode')} onPress={sendCode} busy={busy} />
            ) : (
              <View style={{ gap: 12 }}>
                <Muted>{t('deleteCodeSent').replace('{phone}', user.phone)}</Muted>
                <Field label={t('otp')} value={otp} onChangeText={setOtp} keyboardType="number-pad" maxLength={6} autoComplete="sms-otp" textContentType="oneTimeCode" />
                <Button kind="danger" title={t('deleteConfirm')} onPress={confirm} busy={busy} disabled={otp.length !== 6} />
              </View>
            )}
            <Button kind="ghost" title={t('deleteKeep')} onPress={onClose} />
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const s = StyleSheet.create({
  wrap: { padding: 20, gap: 16 },
  title: { fontSize: 26, fontWeight: '800', color: C.ink },
  body: { fontSize: 16, lineHeight: 23, color: C.ink2 },
});
