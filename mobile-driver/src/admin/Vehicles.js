import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { api } from '../api';
import { C } from '../theme';
import { Button, Card, Chip, Field, Muted, Plate } from '../components/ui';
import { DOCS, DocRows, Empty, Heading, KV, Loading, Pill, Row, Screen, Sheet, attempt, dateOnly, parseDate, useLoad } from './kit';
import { Expiry } from './Drivers';

const VEHICLE_DOCS = DOCS.filter((d) => d.owner === 'vehicle');

export function Vehicles() {
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState(null);
  const [adding, setAdding] = useState(false);
  const list = useLoad(() => api.get('/admin/vehicles'), [], 30000);

  const shown = (list.data || []).filter((v) => !q.trim() || `${v.vehicleNumber} ${v.vehicleModel || ''} ${v.driverName || ''}`.toLowerCase().includes(q.trim().toLowerCase()));
  const current = list.data?.find((v) => v.id === openId);

  return (
    <Screen title="Vehicles" right={<Button title="+ Add vehicle" kind="plate" onPress={() => setAdding(true)} style={s.headBtn} />}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 4, gap: 12 }}>
        <TextInput value={q} onChangeText={setQ} placeholder="Search number, model or driver" placeholderTextColor="#98a2b3" style={s.search} />
        {list.data ? (
          shown.length === 0 ? <Empty>No vehicles found.</Empty> : shown.map((v) => (
            <Row key={v.id} onPress={() => setOpenId(v.id)} style={!v.active && { opacity: 0.55 }}>
              <View style={s.between}>
                <Plate>{v.vehicleNumber}</Plate>
                {!v.active ? <Pill text="Retired" tone="plain" /> : v.driverName ? <Pill text={v.driverName} tone="good" /> : <Pill text="Free" tone="warn" />}
              </View>
              <Muted>{v.vehicleModel || v.vehicleType} · {v.seats} seats · {v.vehicleType}</Muted>
            </Row>
          ))
        ) : (
          <Loading err={list.err} />
        )}
      </ScrollView>
      {current ? <VehicleSheet vehicle={current} onClose={() => setOpenId(null)} onChanged={list.reload} /> : null}
      {adding ? <VehicleSheet onClose={() => setAdding(false)} onChanged={list.reload} onCreated={(v) => { setAdding(false); list.reload().then(() => setOpenId(v.id)); }} /> : null}
    </Screen>
  );
}

// Adds a vehicle (no `vehicle` given) or edits one.
function VehicleSheet({ vehicle: v, onClose, onChanged, onCreated }) {
  const [type, setType] = useState(v?.vehicleType || '');
  const [number, setNumber] = useState(v?.vehicleNumber || '');
  const [model, setModel] = useState(v?.vehicleModel || '');
  const [seats, setSeats] = useState(String(v?.seats || 4));
  const [rc, setRc] = useState(dateOnly(v?.rcExpiry));
  const [ins, setIns] = useState(dateOnly(v?.insuranceExpiry));
  const [busy, setBusy] = useState(false);
  const fares = useLoad(() => api.get('/admin/fares'), []);

  async function save() {
    setBusy(true);
    let saved = null;
    await attempt(async () => {
      if (!type) throw new Error('Choose a vehicle type');
      if (number.trim().length < 3) throw new Error('Enter the vehicle number');
      const n = Number(seats);
      if (!Number.isInteger(n) || n < 1) throw new Error('Seats must be a whole number');
      const body = {
        vehicleType: type, vehicleNumber: number.trim(), vehicleModel: model.trim() || undefined, seats: n,
        rcExpiry: parseDate(rc, 'RC expiry') ?? (v ? null : undefined), insuranceExpiry: parseDate(ins, 'Insurance expiry') ?? (v ? null : undefined),
      };
      saved = v ? await api.patch(`/admin/vehicles/${v.id}`, body) : await api.post('/admin/vehicles', body);
    });
    setBusy(false);
    if (saved) {
      onChanged();
      if (!v) onCreated(saved);
    }
  }

  const setActive = async (active) => {
    setBusy(true);
    const ok = await attempt(() => api.patch(`/admin/vehicles/${v.id}`, { active }));
    setBusy(false);
    if (ok) onChanged();
  };

  return (
    <Sheet title={v ? v.vehicleNumber : 'Add a vehicle'} onClose={onClose} footer={<Button kind="plate" title={v ? 'Save changes' : 'Add vehicle'} onPress={save} busy={busy} />}>
      {v ? (
        <Card style={{ gap: 10 }}>
          <KV k="Driver">{v.driverName ? `${v.driverName} · ${v.driverPhone}` : 'Free (no driver)'}</KV>
          <KV k="Expiry dates">
            <View style={{ gap: 4, alignItems: 'flex-end' }}>
              <Expiry label="RC" date={v.rcExpiry} />
              <Expiry label="Insurance" date={v.insuranceExpiry} />
            </View>
          </KV>
          {!v.active ? <KV k="Status"><Pill text="Retired" tone="plain" /></KV> : null}
        </Card>
      ) : null}

      <Muted style={{ fontWeight: '600' }}>Vehicle type</Muted>
      {fares.data ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {fares.data.map((f) => <Chip key={f.vehicleType} label={f.label} on={type === f.vehicleType} onPress={() => setType(f.vehicleType)} />)}
        </View>
      ) : <Loading err={fares.err} />}
      <Field label="Vehicle number" value={number} onChangeText={setNumber} autoCapitalize="characters" maxLength={20} placeholder="TN 29 AB 1234" />
      <Field label="Model" value={model} onChangeText={setModel} maxLength={60} placeholder="Swift Dzire" />
      <Field label="Seats" value={seats} onChangeText={setSeats} keyboardType="number-pad" maxLength={2} />
      <Field label="RC expiry (YYYY-MM-DD)" value={rc} onChangeText={setRc} placeholder="2030-12-31" maxLength={10} />
      <Field label="Insurance expiry (YYYY-MM-DD)" value={ins} onChangeText={setIns} placeholder="2027-12-31" maxLength={10} />

      {v ? (
        <>
          <Heading>Documents</Heading>
          <DocRows docs={VEHICLE_DOCS} has={v.documents || []} pathFor={(d) => `/admin/vehicles/${v.id}/documents/${d.kind}`} onChanged={onChanged} />
          <Heading>Retire</Heading>
          {v.active ? (
            <>
              <Button kind="danger" title="Retire this vehicle" busy={busy} onPress={() => setActive(false)} />
              <Muted>A vehicle in use cannot be retired. Move its driver to another vehicle first.</Muted>
            </>
          ) : <Button kind="plain" title="Bring back into use" busy={busy} onPress={() => setActive(true)} />}
        </>
      ) : <Muted>After adding the vehicle you can upload its RC book and insurance.</Muted>}
    </Sheet>
  );
}

const s = StyleSheet.create({
  headBtn: { minHeight: 42, paddingHorizontal: 14 },
  search: { minHeight: 48, borderRadius: 12, paddingHorizontal: 14, fontSize: 16, color: C.ink, backgroundColor: C.fill },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
});
