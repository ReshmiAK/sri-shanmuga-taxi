import React, { useState } from 'react';
import { Alert, View } from 'react-native';
import { API_URL, CAN_CHANGE_SERVER, saveServerUrl } from '../config';
import { Button, Field, Muted } from './ui';

// Test builds only (the eas.json "preview" profile): type the address of the backend on the login screen, so a
// phone can be pointed at a PC whose Wi-Fi address changed without building the app again. A store build never shows it.
export function ServerAddress() {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(API_URL);
  const [busy, setBusy] = useState(false);
  if (!CAN_CHANGE_SERVER) return null;

  async function save() {
    let url = value.trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\//.test(url)) url = `http://${url}`;
    if (!/^https?:\/\/[^/\s]+/.test(url)) return Alert.alert('', 'Type the address like http://192.168.1.5:4000');
    setBusy(true);
    try {
      const res = await fetch(`${url}/health`);
      if (!res.ok) throw new Error(`Server answered ${res.status}`);
      await saveServerUrl(url);
      setValue(url);
      setOpen(false);
      Alert.alert('', `Connected. Using ${url}`);
    } catch (e) {
      Alert.alert('Cannot reach this address', `${e.message}\n\nCheck the PC is on, the backend is running, and the phone is on the same Wi-Fi.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ marginTop: 16, gap: 8 }}>
      <Button kind="ghost" title={`Test server: ${API_URL}`} onPress={() => setOpen(!open)} />
      {open ? (
        <>
          <Muted>Address of the backend on your PC, with port 4000.</Muted>
          <Field label="Server address" value={value} onChangeText={setValue} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="http://192.168.1.5:4000" />
          <Button title="Save and test" onPress={save} busy={busy} />
        </>
      ) : null}
    </View>
  );
}
