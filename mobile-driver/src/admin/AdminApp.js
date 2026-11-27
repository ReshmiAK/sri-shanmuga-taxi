import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { C } from '../theme';
import { Account } from '../screens/Account';
import { Monitor } from './Monitor';
import { Drivers } from './Drivers';
import { Vehicles } from './Vehicles';

// The manager's screens. The manager (the admin login) does two things:
//  - decides on new drivers when they join (Drivers: approve or reject, with the company vehicle from Vehicles)
//  - watches the day (Today: rides going on and the drivers active today)
// Booking rides, assigning drivers, fares and reports are not part of this role.
export function AdminApp() {
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState('today');

  const tabs = [
    ['today', 'Today'],
    ['drivers', 'Drivers'],
    ['vehicles', 'Vehicles'],
    ['account', 'Account'],
  ];
  let body;
  if (tab === 'drivers') body = <Drivers />;
  else if (tab === 'vehicles') body = <Vehicles />;
  else if (tab === 'account') body = <Account />;
  else body = <Monitor onOpenDrivers={() => setTab('drivers')} />;

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <View style={{ flex: 1 }}>{body}</View>
      <View style={[s.bar, { paddingBottom: Math.max(insets.bottom, 8) }]}>
        {tabs.map(([key, label]) => (
          <Pressable key={key} style={s.tab} onPress={() => setTab(key)} accessibilityRole="tab" accessibilityState={{ selected: tab === key }}>
            <View style={[s.pill, tab === key && s.pillOn]}>
              <Text style={[s.text, tab === key && { color: C.ink, fontWeight: '800' }]}>{label}</Text>
            </View>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: 'row', backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: C.line, paddingTop: 6 },
  tab: { flex: 1, alignItems: 'center' },
  pill: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 18 },
  pillOn: { backgroundColor: C.fill },
  text: { fontSize: 14, fontWeight: '600', color: C.muted },
});
