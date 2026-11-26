import React, { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { api } from '../api';
import { LiveMap } from '../components/LiveMap';
import { SERVICE_CENTER } from '../config';
import { Account } from '../screens/Account';
import { useSession } from '../session';
import { C, inr, stamp } from '../theme';
import { Button, Card, Field, Muted } from '../components/ui';
import { Empty, Heading, KV, Loading, Pill, Row, Screen, Sheet, attempt, parseDate, useLiveEvents, useLoad } from './kit';

export function More() {
  const [page, setPage] = useState(null);
  const close = () => setPage(null);
  const items = [
    ['map', 'Live driver map', 'Where every online driver is right now'],
    ['fares', 'Fares', 'Rates for each vehicle type'],
    ['reports', 'Reports', 'Trips and revenue by day and by driver'],
    ['customers', 'Customers', 'Search past customers'],
    ['account', 'Account and language', 'Your login, language and log out'],
  ];
  return (
    <Screen title="More">
      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 4, gap: 10 }}>
        {items.map(([key, title, sub]) => (
          <Row key={key} onPress={() => setPage(key)}>
            <Text style={s.itemTitle}>{title}</Text>
            <Muted>{sub}</Muted>
          </Row>
        ))}
      </ScrollView>
      {page === 'map' ? <DriverMap onClose={close} /> : null}
      {page === 'fares' ? <Fares onClose={close} /> : null}
      {page === 'reports' ? <Reports onClose={close} /> : null}
      {page === 'customers' ? <Customers onClose={close} /> : null}
      {page === 'account' ? <Sheet title="Account" onClose={close}><Account embedded /></Sheet> : null}
    </Screen>
  );
}

/* ------------------------------------------------------------------- map */

function DriverMap({ onClose }) {
  const drivers = useLoad(() => api.get('/admin/drivers'), [], 30000);
  const [moved, setMoved] = useState({}); // driverId -> latest live position
  const mapRef = useRef(null);
  const fitted = useRef(false);

  useLiveEvents('driver:status', drivers.reload);
  const { subscribe } = useSession();
  useEffect(
    () => subscribe((event, p) => event === 'driver:location' && setMoved((m) => ({ ...m, [p.driverId]: p }))),
    [subscribe]
  );

  const live = (drivers.data || [])
    .filter((d) => d.approved && d.status !== 'offline' && d.lat != null)
    .map((d) => {
      const p = moved[d.id];
      return { id: `d${d.id}`, lat: p?.lat ?? d.lat, lng: p?.lng ?? d.lng, kind: 'car', label: `${d.name} · ${d.status === 'busy' ? 'on trip' : 'free'}` };
    });

  useEffect(() => {
    if (fitted.current || !live.length) return;
    fitted.current = true;
    mapRef.current?.fit(live.map(({ lat, lng }) => ({ lat, lng })), { top: 60, bottom: 60 });
  }, [live.length]);

  return (
    <Sheet title={`Live map · ${live.length} driver${live.length === 1 ? '' : 's'}`} onClose={onClose}>
      <View style={{ height: 520, borderRadius: 14, overflow: 'hidden' }}>
        <LiveMap ref={mapRef} markers={live} />
      </View>
      <Muted>Cars show drivers who are online or on a trip. Offline drivers are not shown. Dharmapuri centre: {SERVICE_CENTER.latitude}, {SERVICE_CENTER.longitude}.</Muted>
      {drivers.err ? <Muted style={{ color: C.alert }}>{drivers.err}</Muted> : null}
    </Sheet>
  );
}

/* ----------------------------------------------------------------- fares */

const FARE_FIELDS = [
  ['baseFare', 'Base fare (₹)'],
  ['baseKm', 'Base km included'],
  ['perKm', 'Per km after base (₹)'],
  ['perMin', 'Per minute (₹)'],
  ['minFare', 'Minimum fare (₹)'],
  ['nightPercent', 'Night surcharge (%)'],
  ['waitingPerMin', 'Waiting per minute (₹)'],
  ['outstationPerKm', 'Outstation per km (₹)'],
  ['outstationMinKmDay', 'Outstation minimum km a day'],
  ['driverAllowanceDay', 'Driver allowance a day (₹)'],
];

function Fares({ onClose }) {
  const list = useLoad(() => api.get('/admin/fares'), []);
  const [editing, setEditing] = useState(null); // a rule, or {} for a new one
  return (
    <Sheet title="Fares" onClose={onClose}>
      <Muted>Local trips: base fare plus per km after the base km, at least the minimum fare, plus the night surcharge from 10pm to 5am. Outstation trips: per km (at least the daily minimum km) plus the driver allowance for each day.</Muted>
      {list.data ? list.data.map((f) => (
        <Row key={f.vehicleType} onPress={() => setEditing(f)} style={!f.active && { opacity: 0.55 }}>
          <View style={s.between}><Text style={s.itemTitle}>{f.label} · {f.seats} seats</Text>{!f.active ? <Pill text="Hidden" /> : null}</View>
          <Muted>{inr(f.baseFare)} for {f.baseKm} km, then {inr(f.perKm)}/km · min {inr(f.minFare)}</Muted>
          <Muted>Outstation {inr(f.outstationPerKm)}/km, {f.outstationMinKmDay} km a day, allowance {inr(f.driverAllowanceDay)}</Muted>
        </Row>
      )) : <Loading err={list.err} />}
      <Button kind="plate" title="+ Add a vehicle type" onPress={() => setEditing({})} />
      {editing ? <FareSheet rule={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload(); }} /> : null}
    </Sheet>
  );
}

function FareSheet({ rule, onClose, onSaved }) {
  const isNew = !rule.vehicleType;
  const [code, setCode] = useState(rule.vehicleType || '');
  const [label, setLabel] = useState(rule.label || '');
  const [seats, setSeats] = useState(String(rule.seats ?? 4));
  const [vals, setVals] = useState(() => Object.fromEntries(FARE_FIELDS.map(([k]) => [k, String(rule[k] ?? '')])));
  const [active, setActive] = useState(rule.active ?? true);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    const ok = await attempt(async () => {
      const type = code.trim().toLowerCase();
      if (!/^[a-z0-9_-]{2,30}$/.test(type)) throw new Error('Type code: letters, numbers or dashes, for example "sedan"');
      if (!label.trim()) throw new Error('Enter a name for this vehicle type');
      const body = { label: label.trim(), seats: Number(seats), active };
      for (const [k, name] of FARE_FIELDS) {
        const n = Number(vals[k]);
        if (vals[k].trim() === '' || !Number.isFinite(n) || n < 0) throw new Error(`${name} must be a number`);
        body[k] = n;
      }
      if (!Number.isInteger(body.seats) || body.seats < 1) throw new Error('Seats must be a whole number');
      await api.put(`/admin/fares/${type}`, body);
    });
    setBusy(false);
    if (ok) onSaved();
  }

  return (
    <Sheet title={isNew ? 'New vehicle type' : rule.label} onClose={onClose} footer={<Button kind="plate" title="Save fares" onPress={save} busy={busy} />}>
      {isNew ? <Field label="Type code (short, no spaces)" value={code} onChangeText={setCode} autoCapitalize="none" maxLength={30} placeholder="sedan" /> : null}
      <Field label="Name shown to staff and customers" value={label} onChangeText={setLabel} maxLength={40} />
      <Field label="Seats" value={seats} onChangeText={setSeats} keyboardType="number-pad" maxLength={2} />
      {FARE_FIELDS.map(([k, name]) => (
        <Field key={k} label={name} value={vals[k]} onChangeText={(v) => setVals((x) => ({ ...x, [k]: v }))} keyboardType="decimal-pad" />
      ))}
      <View style={s.between}>
        <Text style={s.itemTitle}>Available for booking</Text>
        <Switch value={active} onValueChange={setActive} />
      </View>
    </Sheet>
  );
}

/* --------------------------------------------------------------- reports */

function Reports({ onClose }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [range, setRange] = useState('');
  const report = useLoad(() => api.get(`/admin/reports${range}`), [range]);

  const apply = () =>
    attempt(async () => {
      const f = parseDate(from, 'From date');
      const t = parseDate(to, 'To date');
      setRange(f || t ? `?${[f && `from=${f}`, t && `to=${t}`].filter(Boolean).join('&')}` : '');
    });

  const d = report.data;
  const sum = (rows, k) => rows.reduce((a, r) => a + Number(r[k] || 0), 0);
  return (
    <Sheet title="Reports" onClose={onClose}>
      <Muted>Shows the last 30 days unless you pick dates.</Muted>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Field label="From (YYYY-MM-DD)" value={from} onChangeText={setFrom} maxLength={10} style={{ flex: 1 }} />
        <Field label="To (YYYY-MM-DD)" value={to} onChangeText={setTo} maxLength={10} style={{ flex: 1 }} />
      </View>
      <Button title="Show report" onPress={apply} />
      {d ? (
        <>
          <Card style={{ gap: 10 }}>
            <KV k="Trips">{String(sum(d.daily, 'trips'))}</KV>
            <KV k="Revenue">{inr(sum(d.daily, 'revenue'))}</KV>
            <KV k="Commission">{inr(sum(d.daily, 'commission'))}</KV>
          </Card>
          <Heading>By day</Heading>
          {d.daily.length === 0 ? <Empty>No completed trips in this period.</Empty> : d.daily.map((r) => (
            <View key={r.day} style={s.line}><Text style={s.lineName}>{r.day}</Text><Muted>{r.trips} trips</Muted><Text style={s.lineAmt}>{inr(r.revenue)}</Text></View>
          ))}
          <Heading>By driver</Heading>
          {d.drivers.length === 0 ? <Empty>No completed trips in this period.</Empty> : d.drivers.map((r) => (
            <Card key={r.driverId} style={{ gap: 4 }}>
              <View style={s.between}><Text style={s.itemTitle}>{r.name}</Text><Text style={s.lineAmt}>{inr(r.revenue)}</Text></View>
              <Muted>{r.vehicleNumber} · {r.trips} trips · cash collected {inr(r.cashCollected)} · commission {inr(r.commission)}</Muted>
            </Card>
          ))}
        </>
      ) : <Loading err={report.err} />}
    </Sheet>
  );
}

/* ------------------------------------------------------------- customers */

function Customers({ onClose }) {
  const [q, setQ] = useState('');
  const list = useLoad(() => api.get(`/admin/customers?q=${encodeURIComponent(q.trim())}`), [q]);
  return (
    <Sheet title="Customers" onClose={onClose}>
      <TextInput value={q} onChangeText={setQ} placeholder="Search name or phone" placeholderTextColor="#98a2b3" style={s.search} />
      {list.data ? (
        list.data.length === 0 ? <Empty>No customers found.</Empty> : list.data.map((c) => (
          <Row key={c.id}>
            <Text style={s.itemTitle}>{c.name || 'No name'} · {c.phone}</Text>
            <Muted>{c.trips} trip{c.trips === 1 ? '' : 's'} · spent {inr(c.spent)}{c.lastRide ? ` · last ride ${stamp(c.lastRide)}` : ''}</Muted>
          </Row>
        ))
      ) : <Loading err={list.err} />}
    </Sheet>
  );
}

const s = StyleSheet.create({
  itemTitle: { fontSize: 16, fontWeight: '800', color: C.ink },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  search: { minHeight: 48, borderRadius: 12, paddingHorizontal: 14, fontSize: 16, color: C.ink, backgroundColor: C.fill },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: C.line },
  lineName: { flex: 1, fontSize: 15, fontWeight: '700', color: C.ink },
  lineAmt: { fontSize: 15, fontWeight: '800', color: C.ink },
});
