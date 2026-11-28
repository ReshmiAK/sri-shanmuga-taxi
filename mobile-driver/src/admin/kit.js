// Small building blocks shared by the office (admin) screens.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import * as Sharing from 'expo-sharing';
import { API_URL } from '../config';
import { api, authHeader } from '../api';
import { useSession } from '../session';
import { C } from '../theme';
import { Button, Muted } from '../components/ui';

// Loads data once, again when `deps` change, and every `pollMs` if given. Keeps the old data while reloading.
export function useLoad(fn, deps = [], pollMs = 0) {
  const [state, setState] = useState({ data: null, err: '', loading: true });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const reload = useCallback(async () => {
    try {
      setState({ data: await fnRef.current(), err: '', loading: false });
    } catch (e) {
      setState((s) => ({ ...s, err: e.message, loading: false }));
    }
  }, []);
  useEffect(() => {
    setState((s) => ({ ...s, loading: true }));
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    if (!pollMs) return undefined;
    const id = setInterval(reload, pollMs);
    return () => clearInterval(id);
  }, [pollMs, reload]);
  return { ...state, reload };
}

// Runs `fn(event, payload)` shortly after any of the named server events (comma separated) arrives.
export function useLiveEvents(names, fn) {
  const { subscribe } = useSession();
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const wanted = names.split(',');
    let timer;
    const off = subscribe((event, payload) => {
      if (!wanted.includes(event)) return;
      clearTimeout(timer);
      timer = setTimeout(() => ref.current(event, payload), 300);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [names, subscribe]);
}

// Full-screen page that slides over the current one.
export function Sheet({ title, onClose, children, footer }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: C.bg, paddingTop: insets.top }}>
        <View style={s.sheetHead}>
          <Text style={s.sheetTitle} numberOfLines={1}>{title}</Text>
          <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button">
            <Text style={s.close}>Close</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 12 }} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
        {footer ? <View style={[s.footer, { paddingBottom: Math.max(insets.bottom, 12) }]}>{footer}</View> : null}
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function Screen({ title, right, children }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: C.bg, paddingTop: insets.top }}>
      <View style={s.screenHead}>
        <Text style={s.screenTitle}>{title}</Text>
      </View>
      {right ? <View style={s.screenAction}>{right}</View> : null}
      {children}
    </View>
  );
}

const TONES = {
  good: { bg: '#E6F4EC', fg: C.green },
  bad: { bg: '#FBEDEC', fg: C.alert },
  warn: { bg: '#FBF0E0', fg: C.orange },
  dark: { bg: C.ink, fg: '#fff' },
  plain: { bg: C.fill, fg: C.ink2 },
};
export function Pill({ text, tone = 'plain' }) {
  const t = TONES[tone];
  return (
    <View style={[s.pill, { backgroundColor: t.bg }]}>
      <Text style={[s.pillText, { color: t.fg }]}>{text}</Text>
    </View>
  );
}

export function Row({ children, onPress, style }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={({ pressed }) => [s.row, pressed && { opacity: 0.8 }, style]}>
      {children}
    </Pressable>
  );
}

export function KV({ k, children }) {
  return (
    <View style={s.kv}>
      <Text style={s.k}>{k}</Text>
      <View style={{ flex: 1, alignItems: 'flex-end' }}>
        {typeof children === 'string' || typeof children === 'number' ? <Text style={s.v}>{children}</Text> : children}
      </View>
    </View>
  );
}

export const Heading = ({ children }) => <Text style={s.heading}>{children}</Text>;

export function Loading({ err }) {
  return err ? <Text style={{ color: C.alert, padding: 16 }}>{err}</Text> : <ActivityIndicator color={C.ink} style={{ margin: 24 }} />;
}

export const Empty = ({ children }) => <Muted style={{ textAlign: 'center', padding: 24 }}>{children}</Muted>;

// Runs an action, shows its error as an alert, and reports whether it worked.
export async function attempt(fn) {
  try {
    await fn();
    return true;
  } catch (e) {
    Alert.alert('', e.message);
    return false;
  }
}

/* ---------------------------------------------------------------- documents */

// `driver` documents belong to the driver, `vehicle` ones to the vehicle they drive.
export const DOCS = [
  { kind: 'photo', label: 'Driver photo', owner: 'driver' },
  { kind: 'licence', label: 'Licence', owner: 'driver' },
  { kind: 'rc', label: 'RC book', owner: 'vehicle' },
  { kind: 'insurance', label: 'Insurance', owner: 'vehicle' },
];

const MAX_BYTES = 3 * 1024 * 1024; // the server refuses anything bigger
const TYPES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };

// Picks a document (camera, gallery, or a PDF/image file) and uploads it to `path`. Returns false if cancelled.
async function uploadDocument(path, source) {
  let uri;
  let type;
  if (source === 'file') {
    const res = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/jpeg', 'image/png'], copyToCacheDirectory: true });
    if (res.canceled) return false;
    const a = res.assets[0];
    type = a.mimeType && Object.values(TYPES).includes(a.mimeType) ? a.mimeType : TYPES[(a.name || '').split('.').pop().toLowerCase()];
    if (!type) throw new Error('Choose a PDF, JPG or PNG file.');
    uri = a.uri;
  } else {
    const ask = source === 'camera' ? ImagePicker.requestCameraPermissionsAsync : ImagePicker.requestMediaLibraryPermissionsAsync;
    if (!(await ask()).granted) throw new Error('Allow access to take or choose a photo.');
    const opts = { mediaTypes: ['images'], quality: 0.5 }; // compressed to JPEG so it fits the size limit
    const res = source === 'camera' ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    if (res.canceled) return false;
    uri = res.assets[0].uri;
    type = 'image/jpeg';
  }
  const file = new File(uri);
  if (!file.size) throw new Error('Could not read that file. Please try again.');
  if (file.size > MAX_BYTES) throw new Error('That file is bigger than 3 MB. Take a smaller photo or compress the PDF.');
  await api.uploadFile(path, file, type);
  return true;
}

// Downloads a stored document. Images open in a viewer; a PDF opens in whatever PDF app the phone has.
async function openDocument(path, title, showImage) {
  const res = await fetch(`${API_URL}/api${path}`, { headers: authHeader() });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Could not open the document');
  const bytes = new Uint8Array(await res.arrayBuffer());
  const isPdf = bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46; // "%PDF"
  const file = new File(Paths.cache, isPdf ? 'document-view.pdf' : 'document-view.img');
  file.create({ overwrite: true });
  file.write(bytes);
  if (!isPdf) return showImage({ title, uri: file.uri });
  if (!(await Sharing.isAvailableAsync())) throw new Error('This phone cannot open PDF files from the app.');
  await Sharing.shareAsync(file.uri, { mimeType: 'application/pdf', dialogTitle: title });
}

function ImageViewer({ title, uri, onClose }) {
  return (
    <Sheet title={title} onClose={onClose}>
      <Image source={{ uri }} style={{ width: '100%', height: 480 }} resizeMode="contain" />
    </Sheet>
  );
}

// Asks where the document comes from.
const DOC_TEXT = {
  working: 'Working…', uploaded: 'Uploaded', missing: 'Missing', view: 'View', replace: 'Replace', upload: 'Upload',
  camera: 'Take a photo', gallery: 'Choose from gallery', file: 'Choose a PDF or file', cancel: 'Cancel',
  help: 'Take a photo of the original, or choose a photo or PDF you already have. Up to 3 MB.',
};

function SourcePicker({ label, text, onPick, onClose }) {
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={s.scrim} onPress={onClose}>
        <View style={s.choices}>
          <Text style={s.choiceTitle}>{label}</Text>
          <Muted>{text.help}</Muted>
          <Button title={text.camera} onPress={() => onPick('camera')} />
          <Button kind="plain" title={text.gallery} onPress={() => onPick('gallery')} />
          <Button kind="plain" title={text.file} onPress={() => onPick('file')} />
          <Button kind="ghost" title={text.cancel} onPress={onClose} />
        </View>
      </Pressable>
    </Modal>
  );
}

// One row per document: uploaded or missing, with View and Upload buttons.
export function DocRows({ docs, has, pathFor, onChanged, text: custom, readOnly }) {
  const text = { ...DOC_TEXT, ...custom };
  const [image, setImage] = useState(null);
  const [choosing, setChoosing] = useState(null); // the document being uploaded
  const [busy, setBusy] = useState(null); // kind being sent or opened
  const work = async (kind, fn) => {
    setBusy(kind);
    await attempt(fn);
    setBusy(null);
  };
  return (
    <>
      {docs.map((d) => {
        const have = has.includes(d.kind);
        return (
          <View key={d.kind} style={s.docRow}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={s.docName}>{d.label}</Text>
              <Pill text={busy === d.kind ? text.working : have ? text.uploaded : text.missing} tone={have ? 'good' : 'bad'} />
            </View>
            {have ? <Button kind="ghost" title={text.view} disabled={!!busy} onPress={() => work(d.kind, () => openDocument(pathFor(d), d.label, setImage))} style={s.small} /> : null}
            {readOnly ? null : <Button kind="plain" title={have ? text.replace : text.upload} disabled={!!busy} onPress={() => setChoosing(d)} style={s.small} />}
          </View>
        );
      })}
      {choosing ? (
        <SourcePicker
          label={choosing.label}
          text={text}
          onClose={() => setChoosing(null)}
          onPick={(source) => {
            const d = choosing;
            setChoosing(null);
            work(d.kind, async () => (await uploadDocument(pathFor(d), source)) && onChanged());
          }}
        />
      ) : null}
      {image ? <ImageViewer {...image} onClose={() => setImage(null)} /> : null}
    </>
  );
}

// A list to choose one item from, in its own sheet. `render(item)` draws a row, `search(item, q)` filters.
export function PickList({ title, items, render, search, onPick, onClose, empty = 'Nothing to choose.' }) {
  const [q, setQ] = useState('');
  const shown = q && search ? items.filter((i) => search(i, q.toLowerCase())) : items;
  return (
    <Sheet title={title} onClose={onClose}>
      {search ? <TextInput value={q} onChangeText={setQ} placeholder="Search" placeholderTextColor="#98a2b3" style={s.search} /> : null}
      {shown.length === 0 ? <Empty>{empty}</Empty> : shown.map((i, n) => <Row key={n} onPress={() => onPick(i)}>{render(i)}</Row>)}
    </Sheet>
  );
}

export const isoDate = (d) => d.toISOString().slice(0, 10);
export const dateOnly = (v) => (v ? String(v).slice(0, 10) : '');
// '' becomes null; anything else must look like YYYY-MM-DD.
export function parseDate(text, label) {
  const v = (text || '').trim();
  if (!v) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`${label} must look like 2027-03-31`);
  return v;
}

const s = StyleSheet.create({
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.line },
  sheetTitle: { flex: 1, fontSize: 18, fontWeight: '800', color: C.ink, marginRight: 12 },
  close: { fontSize: 16, fontWeight: '700', color: C.focus },
  footer: { padding: 12, borderTopWidth: 1, borderTopColor: C.line, gap: 8, backgroundColor: C.bg },
  screenHead: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8 },
  screenAction: { paddingHorizontal: 16, paddingBottom: 8 },
  screenTitle: { fontSize: 26, fontWeight: '800', color: C.ink },
  pill: { alignSelf: 'flex-start', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 3 },
  pillText: { fontSize: 12, fontWeight: '800' },
  row: { backgroundColor: '#fff', borderRadius: 14, borderWidth: 1, borderColor: C.line, padding: 14, gap: 6 },
  kv: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
  k: { fontSize: 14, color: C.muted, fontWeight: '600', width: 110 },
  v: { fontSize: 15, color: C.ink, fontWeight: '600', textAlign: 'right' },
  heading: { fontSize: 13, fontWeight: '800', color: C.muted, textTransform: 'uppercase', letterSpacing: 0.5, marginTop: 8 },
  docRow: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: C.fill, borderRadius: 12, padding: 10 },
  docName: { fontSize: 15, color: C.ink, fontWeight: '700' },
  small: { minHeight: 40, paddingHorizontal: 12 },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  choices: { backgroundColor: C.bg, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 10 },
  choiceTitle: { fontSize: 18, fontWeight: '800', color: C.ink },
  search: { minHeight: 48, borderRadius: 12, paddingHorizontal: 14, fontSize: 16, color: C.ink, backgroundColor: C.fill },
});
