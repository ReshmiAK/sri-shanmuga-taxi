import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { C } from '../theme';
import { Rides } from './Rides';
import { Drivers } from './Drivers';
import { Vehicles } from './Vehicles';
import { More } from './More';

const TABS = [
  ['rides', 'Rides', Rides],
  ['drivers', 'Drivers', Drivers],
  ['vehicles', 'Vehicles', Vehicles],
  ['more', 'More', More],
];

// The office panel for an admin login: dispatch, drivers, vehicles, fares, reports.
export function AdminApp() {
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState('rides');
  const Body = TABS.find(([key]) => key === tab)[2];
  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <View style={{ flex: 1 }}><Body /></View>
      <View style={[s.bar, { paddingBottom: Math.max(insets.bottom, 8) }]}>
        {TABS.map(([key, label]) => (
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
