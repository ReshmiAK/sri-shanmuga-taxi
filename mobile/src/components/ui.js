import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { C } from '../theme';

export function Button({ title, onPress, kind = 'primary', busy, disabled, style }) {
  const off = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={off ? undefined : onPress}
      style={({ pressed }) => [
        s.btn,
        kind === 'primary' && s.btnPrimary,
        kind === 'plate' && s.btnPlate,
        kind === 'ghost' && s.btnGhost,
        kind === 'danger' && s.btnDanger,
        off && { opacity: 0.5 },
        pressed && { opacity: 0.8 },
        style,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={kind === 'primary' ? '#fff' : C.ink} />
      ) : (
        <Text style={[s.btnText, kind === 'primary' && { color: '#fff' }, kind === 'danger' && { color: C.alert }]}>{title}</Text>
      )}
    </Pressable>
  );
}

export function Field({ label, style, ...props }) {
  return (
    <View style={[{ marginBottom: 12 }, style]}>
      {label ? <Text style={s.label}>{label}</Text> : null}
      <TextInput placeholderTextColor="#98a2b3" style={s.input} {...props} />
    </View>
  );
}

export function Plate({ children, big }) {
  return (
    <View style={[s.plate, big && { paddingHorizontal: 12, paddingVertical: 3 }]}>
      <Text style={[s.plateText, big && { fontSize: 24 }]}>{children}</Text>
    </View>
  );
}

export function Seg({ options, value, onChange }) {
  return (
    <View style={s.seg}>
      {options.map((o) => (
        <Pressable key={o.value} onPress={() => onChange(o.value)} style={[s.segItem, value === o.value && s.segOn]} accessibilityRole="radio" accessibilityState={{ selected: value === o.value }}>
          <Text style={[s.segText, value === o.value && { color: '#fff' }]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function Chip({ label, on, onPress }) {
  return (
    <Pressable onPress={onPress} style={[s.chip, on && s.chipOn]}>
      <Text style={[s.chipText, on && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

export function Card({ children, style }) {
  return <View style={[s.card, style]}>{children}</View>;
}

export const Muted = ({ children, style, ...rest }) => (
  <Text style={[{ color: C.muted, fontSize: 13 }, style]} {...rest}>
    {children}
  </Text>
);

const s = StyleSheet.create({
  btn: { minHeight: 48, borderRadius: 10, paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: C.line, backgroundColor: '#fff' },
  btnPrimary: { backgroundColor: C.ink, borderColor: C.ink },
  btnPlate: { backgroundColor: C.plate, borderColor: C.plateInk, borderWidth: 1.5 },
  btnGhost: { backgroundColor: 'transparent' },
  btnDanger: { borderColor: '#e6b8b4' },
  btnText: { fontSize: 16, fontWeight: '600', color: C.ink },
  label: { fontSize: 13, color: C.ink2, marginBottom: 4, fontWeight: '500' },
  input: { minHeight: 48, borderWidth: 1, borderColor: C.line, borderRadius: 10, paddingHorizontal: 12, fontSize: 16, color: C.ink, backgroundColor: '#fff' },
  plate: { alignSelf: 'flex-start', backgroundColor: C.plate, borderWidth: 1.5, borderColor: C.plateInk, borderRadius: 5, paddingHorizontal: 8, paddingVertical: 1 },
  plateText: { fontWeight: '800', letterSpacing: 1, color: C.plateInk, fontSize: 15 },
  seg: { flexDirection: 'row', borderWidth: 1, borderColor: C.line, borderRadius: 10, overflow: 'hidden', backgroundColor: '#fff' },
  segItem: { flex: 1, minHeight: 42, alignItems: 'center', justifyContent: 'center' },
  segOn: { backgroundColor: C.ink },
  segText: { fontWeight: '600', color: C.ink },
  chip: { paddingHorizontal: 14, minHeight: 38, borderRadius: 19, borderWidth: 1, borderColor: C.line, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', marginRight: 8, marginBottom: 8 },
  chipOn: { backgroundColor: C.ink, borderColor: C.ink },
  chipText: { color: C.ink, fontWeight: '500' },
  card: { backgroundColor: C.card, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: C.line },
});
