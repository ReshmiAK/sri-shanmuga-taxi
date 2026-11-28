import React, { useEffect, useState } from 'react';
import { ActivityIndicator, BackHandler, KeyboardAvoidingView, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { SessionProvider, useSession } from './src/session';
import { AskName, LoginScreen } from './src/screens/LoginScreen';
import { CustomerHome } from './src/screens/CustomerHome';
import { RideScreen } from './src/screens/RideScreen';
import { Account, Trips } from './src/screens/Account';
import { Button, Muted } from './src/components/ui';
import { C } from './src/theme';
import { ErrorBoundary } from './src/components/ErrorBoundary';

function Shell() {
  const { t, user, ride } = useSession();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState('book');

  // Back from Trips or Account returns to Book instead of closing the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (tab === 'book') return false;
      setTab('book');
      return true;
    });
    return () => sub.remove();
  }, [tab]);

  const tabs = [['book', t('book')], ['trips', t('trips')], ['account', t('account')]];

  let body;
  if (tab === 'trips') body = <Trips onRepeat={() => setTab('book')} />;
  else if (tab === 'account') body = <Account />;
  else body = ride ? <RideScreen /> : <CustomerHome />;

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
  // A driver or office login saved on this phone before the apps were split.
  if (user.role !== 'customer') {
    return (
      <View style={s.center}>
        <Muted style={{ color: '#fff', fontSize: 16, textAlign: 'center', padding: 24 }}>{t('wrongApp')}</Muted>
        <Button kind="plate" title={t('logout')} onPress={logout} />
      </View>
    );
  }
  if (!user.name) return <AskName />;
  return <Shell />;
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
