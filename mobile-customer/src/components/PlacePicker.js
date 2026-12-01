import React, { useEffect, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api } from '../api';
import { useSession } from '../session';
import { C } from '../theme';
import { Muted } from './ui';

// Full-screen place search used to change the pickup or the drop after the route has been chosen.
// `suggestions` ({ address, lat, lng }) are shown until the customer starts typing.
export function PlacePicker({ title, suggestions = [], onPick, onClose }) {
  const { t } = useSession();
  const [q, setQ] = useState('');
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const text = q.trim();
    if (text.length < 3) {
      setResults(null);
      return undefined;
    }
    let stale = false;
    setBusy(true);
    const id = setTimeout(async () => {
      try {
        const r = await api.get('/places/search?q=' + encodeURIComponent(text));
        if (!stale) setResults(r);
      } catch {
        if (!stale) setResults([]);
      } finally {
        if (!stale) setBusy(false);
      }
    }, 350);
    return () => {
      stale = true;
      clearTimeout(id);
    };
  }, [q]);

  const rows = results
    ? results.map((p) => ({ name: p.name, address: p.address, lat: p.lat, lng: p.lng }))
    : suggestions.map((p) => ({ name: p.address.split(',')[0], address: p.address, lat: p.lat, lng: p.lng }));

  return (
    <Modal animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
          <View style={s.head}>
            <Pressable onPress={onClose} hitSlop={12} accessibilityLabel={t('back')}><Text style={s.back}>←</Text></Pressable>
            <Text style={s.title}>{title}</Text>
          </View>
          <View style={s.inputRow}>
            <TextInput value={q} onChangeText={setQ} autoFocus placeholder={t('searchPlace')} placeholderTextColor="#8A8A8A" style={s.input} returnKeyType="search" />
            {busy && <ActivityIndicator color={C.ink} />}
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}>
            {results && results.length === 0 && !busy && <Muted style={{ paddingVertical: 12 }}>{t('noResults')}</Muted>}
            {!results && suggestions.length > 0 && <Muted style={{ marginVertical: 6, fontWeight: '600' }}>{t('recent')}</Muted>}
            {rows.map((p, i) => (
              <Pressable key={i} onPress={() => onPick(p)} style={s.row}>
                <View style={s.icon}><Text style={{ fontSize: 16 }}>{results ? '📍' : '🕘'}</Text></View>
                <View style={{ flex: 1 }}>
                  <Text numberOfLines={1} style={s.name}>{p.name}</Text>
                  <Text numberOfLines={1} style={s.addr}>{p.address}</Text>
                </View>
              </Pressable>
            ))}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16 },
  back: { fontSize: 24, fontWeight: '800', color: C.ink },
  title: { fontSize: 20, fontWeight: '800', color: C.ink },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginBottom: 8, backgroundColor: '#fff', borderRadius: 14, borderWidth: 1, borderColor: C.line, paddingHorizontal: 14 },
  input: { flex: 1, minHeight: 50, fontSize: 16, color: C.ink },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#ECECEC' },
  icon: { width: 36, height: 36, borderRadius: 18, backgroundColor: C.fill, alignItems: 'center', justifyContent: 'center' },
  name: { fontSize: 15, fontWeight: '700', color: C.ink },
  addr: { fontSize: 13, color: C.muted, marginTop: 1 },
});
