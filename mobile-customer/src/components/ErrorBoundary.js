import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

// If a screen crashes while it is being drawn, show this instead of a blank screen or a closed app.
// It has fixed English and Tamil text because it must work even when the rest of the app does not.
export class ErrorBoundary extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    console.error('Screen crashed:', error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <View style={s.box}>
        <Text style={s.title}>Something went wrong</Text>
        <Text style={s.title}>ஏதோ பிழை ஏற்பட்டது</Text>
        <Pressable onPress={() => this.setState({ failed: false })} style={s.btn} accessibilityRole="button">
          <Text style={s.btnText}>Try again · மீண்டும் முயற்சி</Text>
        </Pressable>
      </View>
    );
  }
}

const s = StyleSheet.create({
  box: { flex: 1, backgroundColor: '#0B0B0B', alignItems: 'center', justifyContent: 'center', padding: 24, gap: 10 },
  title: { color: '#fff', fontSize: 20, fontWeight: '800', textAlign: 'center' },
  btn: { marginTop: 16, backgroundColor: '#F6C90E', borderRadius: 12, paddingHorizontal: 22, paddingVertical: 14 },
  btnText: { color: '#14171C', fontSize: 16, fontWeight: '800' },
});
