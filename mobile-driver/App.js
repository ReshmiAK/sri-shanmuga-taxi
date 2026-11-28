import React, { useEffect, useState } from 'react';
import { ActivityIndicator, BackHandler, KeyboardAvoidingView, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { SessionProvider, useSession } from './src/session';
import { LoginScreen } from './src/screens/LoginScreen';
import { DriverHome, Earnings } from './src/screens/DriverHome';
import { Account } from './src/screens/Account';
import { AdminApp } from './src/admin/AdminApp';
import { Button, Muted } from './src/components/ui';
import { C } from './src/theme';
import { ErrorBoundary } from './src/components/ErrorBoundary';

function DriverShell() {
  const { t } = useSession();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState('drive');
  // Back from Earnings or Account returns to Drive instead of closing the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (tab === 'drive') return false;
      setTab('drive');
      return true;
    });
    return () => sub.remove();
  }, [tab]);

  const tabs = [['drive', t('drive')], ['earn', t('earnings')], ['account', t('account')]];

  let body;
  if (tab === 'earn') body = <Earnings />;
  else if (tab === 'account') body = <Account />;
  else body = <DriverHome />;

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <View style={{ flex: 1 }}>{body}</View>
      <View style={[s.bar, { paddingBottom: Math.max(insets.bottom, 8) }]}>
        {tabs.map(([key, label]) => (
          <Pressable key={key} style={s.tab} onPress={() => setTab(key)} accessibilityRole="tab" accessibilityState={{ selected: tab === key }}>
            <View style={[s.tabPill, tab === key && s.tabPillOn]}>
              <Text style={[s.tabText, tab === key && { color: C.ink, fontWeight: '800' }]}>{label}</Text>
            </View>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function Root() {
  const { booting, user, t, logout } = useSession();
  if (booting) {
    return (
      <View style={s.center}>
        <ActivityIndicator color={C.plate} size="large" />
      </View>
    );
  }
  if (!user) return <LoginScreen />;
  if (user.role === 'admin') return <AdminApp />;
  if (user.role === 'driver') return <DriverShell />;
  // A customer login saved on this phone before the apps were split.
  return (
    <View style={s.center}>
      <Muted style={{ color: '#fff', fontSize: 16, textAlign: 'center', padding: 24 }}>{t('wrongApp')}</Muted>
      <Button kind="plate" title={t('logout')} onPress={logout} />
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <ErrorBoundary>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
          <SessionProvider>
            <Root />
          </SessionProvider>
        </KeyboardAvoidingView>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}

const s = StyleSheet.create({
  center: { flex: 1, backgroundColor: C.ink, alignItems: 'center', justifyContent: 'center' },
  bar: { flexDirection: 'row', backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: C.line, paddingTop: 6 },
  tab: { flex: 1, alignItems: 'center' },
  tabPill: { paddingHorizontal: 18, paddingVertical: 7, borderRadius: 18 },
  tabPillOn: { backgroundColor: C.fill },
  tabText: { fontSize: 14, fontWeight: '600', color: C.muted },
});
