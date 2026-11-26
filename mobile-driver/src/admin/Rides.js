import React, { useEffect, useRef, useState } from 'react';
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, Vibration, View } from 'react-native';
import { api } from '../api';
import { C, inr, stamp } from '../theme';
import { Button, Card, Chip, Field, Muted, Seg } from '../components/ui';
import { Empty, Heading, KV, Loading, PickList, Pill, Row, Screen, Sheet, attempt, useLiveEvents, useLoad } from './kit';

const FILTERS = [
  ['requested', 'Needs a driver'],
  ['assigned,arrived,started', 'On trip'],
  ['scheduled', 'Scheduled'],
  ['completed', 'Completed'],
  ['cancelled', 'Cancelled'],
  ['', 'All'],
];

const STATUS = {
  requested: ['Needs a driver', 'bad'],
  assigned: ['Driver on the way', 'warn'],
  arrived: ['Driver arrived', 'warn'],
  started: ['On trip', 'dark'],
  scheduled: ['Scheduled', 'plain'],
  completed: ['Completed', 'good'],
  cancelled: ['Cancelled', 'bad'],
};

const call = (n) => Linking.openURL(`tel:${n}`);

/* ------------------------------------------------------------------ list */

export function Rides() {
  const [filter, setFilter] = useState('requested');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null); // ride being looked at
  const [booking, setBooking] = useState(false);

  const stats = useLoad(() => api.get('/admin/dashboard'), [], 20000);
  const list = useLoad(
    () => api.get(`/admin/rides?limit=100${filter ? `&status=${filter}` : ''}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`),
    [filter, q],
    15000
  );

  useLiveEvents('ride:update,ride:unassigned,driver:status', () => {
    stats.reload();
    list.reload();
  });
  // A ride nobody accepted: buzz so the office notices, as the web panel beeps.
  useLiveEvents('ride:unassigned', () => Vibration.vibrate([0, 500, 250, 500]));
  useLiveEvents('ride:otp_locked', (_e, p) => Alert.alert('Trip code locked', `Ride #${p?.rideId}: the driver entered the wrong code too many times. Assign the ride again to give a fresh set of tries.`));
  useLiveEvents('driver:auto_suspended', (_e, p) => Alert.alert('Driver suspended', `${p?.name || 'A driver'} was suspended. ${p?.note || ''}`));

  const d = stats.data;
  return (
    <Screen title="Rides" right={<Button title="+ New booking" kind="plate" onPress={() => setBooking(true)} style={s.headBtn} />}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 4, gap: 12 }}>
        {d ? (
          <View style={s.stats}>
            <Stat n={d.waiting} label="Waiting" tone={d.waiting > 0 ? C.alert : C.ink} />
            <Stat n={d.onTrip} label="On trip" />
            <Stat n={d.scheduled} label="Scheduled" />
            <Stat n={`${d.driversOnline}/${d.driversBusy}`} label="Free/busy" />
            <Stat n={d.completedToday} label="Done today" />
            <Stat n={inr(d.revenueToday)} label="Revenue today" />
          </View>
        ) : null}

        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          {FILTERS.map(([v, label]) => (
            <Chip key={label} label={label} on={filter === v} onPress={() => setFilter(v)} />
          ))}
        </ScrollView>
        <TextInput value={q} onChangeText={setQ} placeholder="Search name, phone or ride number" placeholderTextColor="#98a2b3" style={s.search} />

        {list.data ? (
          list.data.length === 0 ? <Empty>No rides here.</Empty> : list.data.map((r) => <RideRow key={r.id} ride={r} onPress={() => setOpen(r)} />)
        ) : (
          <Loading err={list.err} />
        )}
      </ScrollView>
      {open ? <RideSheet ride={open} onClose={() => setOpen(null)} onChanged={() => { list.reload(); stats.reload(); }} /> : null}
      {booking ? <BookingSheet onClose={() => setBooking(false)} onCreated={() => { setBooking(false); list.reload(); stats.reload(); }} /> : null}
    </Screen>
  );
}

const Stat = ({ n, label, tone = C.ink }) => (
  <View style={s.stat}>
    <Text style={[s.statN, { color: tone }]}>{n}</Text>
    <Muted>{label}</Muted>
  </View>
);

function RideRow({ ride: r, onPress }) {
  const [label, tone] = STATUS[r.status] || [r.status, 'plain'];
  return (
    <Row onPress={onPress}>
      <View style={s.between}>
        <Text style={s.id}>#{r.id} · {r.status === 'scheduled' ? stamp(r.scheduledAt) : stamp(r.createdAt)}</Text>
        <Pill text={label} tone={tone} />
      </View>
      <Text style={s.who}>{r.customerName || 'Customer'} · {r.customerPhone}</Text>
      <Text numberOfLines={1} style={s.addr}>{r.pickupAddress}</Text>
      <Text numberOfLines={1} style={s.addr}>→ {r.dropAddress}</Text>
      <View style={s.between}>
        <Muted>{r.driverName ? `${r.driverName} · ${r.vehicleNumber}` : r.vehicleLabel || r.vehicleType || 'Any vehicle'}{r.source === 'phone' ? ' · phone booking' : ''}</Muted>
        <Text style={s.fare}>{inr(r.status === 'completed' ? r.fareFinal : r.fareEstimate)}</Text>
      </View>
    </Row>
  );
}

/* ---------------------------------------------------------------- one ride */

function RideSheet({ ride: first, onClose, onChanged }) {
  const [r, setR] = useState(first);
  const [picking, setPicking] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [fare, setFare] = useState(String(first.fareFinal ?? first.fareEstimate ?? ''));
  const [notes, setNotes] = useState(first.notes || '');
  const [pay, setPay] = useState(first.paymentStatus || 'pending');
  const [busy, setBusy] = useState(false);

  // Keep the sheet in step with live changes to this ride.
  useLiveEvents('ride:update', (_e, p) => p?.id === r.id && setR(p));

  const live = ['scheduled', 'requested', 'assigned', 'arrived', 'started'].includes(r.status);
  const canAssign = ['scheduled', 'requested', 'assigned', 'arrived'].includes(r.status);
  const [label, tone] = STATUS[r.status] || [r.status, 'plain'];
  const run = async (fn) => {
    setBusy(true);
    const ok = await attempt(fn);
    setBusy(false);
    if (ok) onChanged();
    return ok;
  };

  const drivers = useLoad(() => (picking ? api.get('/admin/drivers') : Promise.resolve(null)), [picking]);

  return (
    <Sheet title={`Ride #${r.id}`} onClose={onClose}>
      <Pill text={label} tone={tone} />
      <Card style={{ gap: 10 }}>
        <KV k="Customer">{`${r.customerName || 'Customer'}`}</KV>
        <KV k="Phone"><Pressable onPress={() => call(r.customerPhone)}><Text style={s.link}>{r.customerPhone}</Text></Pressable></KV>
        <KV k="Pickup">{r.pickupAddress}</KV>
        <KV k="Drop">{r.dropAddress}</KV>
        <KV k="Trip">{`${r.tripType === 'outstation' ? `Outstation, ${r.days} day${r.days > 1 ? 's' : ''}` : 'Local'}${r.roundTrip ? ', round trip' : ''}`}</KV>
        <KV k="Vehicle">{r.vehicleLabel || r.vehicleType || 'Any'}</KV>
        {r.distanceKm != null ? <KV k="Distance">{`${Math.round(r.distanceKm * 10) / 10} km`}</KV> : null}
        {r.scheduledAt ? <KV k="Pickup time">{stamp(r.scheduledAt)}</KV> : null}
        <KV k="Estimate">{inr(r.fareEstimate)}</KV>
        {r.fareFinal != null ? <KV k="Final fare">{inr(r.fareFinal)}</KV> : null}
        <KV k="Payment">{`${r.paymentMethod === 'upi' ? 'UPI' : 'Cash'} · ${r.paymentStatus}`}</KV>
        {r.notes ? <KV k="Notes">{r.notes}</KV> : null}
        {r.cancelReason ? <KV k="Cancelled">{`${r.cancelledBy || ''}: ${r.cancelReason}`}</KV> : null}
        {live ? <KV k="Trip code">{r.startOtp}</KV> : null}
        {r.otpAttempts > 0 && live ? <KV k="Wrong codes">{String(r.otpAttempts)}</KV> : null}
      </Card>

      {r.driverName ? (
        <Card style={{ gap: 10 }}>
          <Heading>Driver</Heading>
          <KV k="Name">{r.driverName}</KV>
          <KV k="Vehicle">{`${r.vehicleNumber || ''} ${r.vehicleModel || ''}`.trim()}</KV>
          {r.driverPhone ? <KV k="Phone"><Pressable onPress={() => call(r.driverPhone)}><Text style={s.link}>{r.driverPhone}</Text></Pressable></KV> : null}
        </Card>
      ) : null}

      {canAssign ? <Button kind="plate" title={r.driverId ? 'Assign to another driver' : 'Assign a driver'} onPress={() => setPicking(true)} busy={busy} /> : null}
      {live && !cancelling ? <Button kind="danger" title="Cancel this ride" onPress={() => setCancelling(true)} /> : null}
      {cancelling ? (
        <Card style={{ gap: 8 }}>
          <Field label="Reason (optional)" value={reason} onChangeText={setReason} maxLength={200} />
          <Button kind="danger" title="Confirm cancel" busy={busy} onPress={async () => { if (await run(async () => setR(await api.post(`/admin/rides/${r.id}/cancel`, { reason: reason.trim() || undefined })))) setCancelling(false); }} />
          <Button kind="ghost" title="Keep the ride" onPress={() => setCancelling(false)} />
        </Card>
      ) : null}

      {r.status === 'completed' ? (
        <Card style={{ gap: 8 }}>
          <Heading>Correct this trip</Heading>
          <Field label="Final fare (₹)" value={fare} onChangeText={setFare} keyboardType="decimal-pad" />
          <Seg value={pay} onChange={setPay} options={[{ value: 'pending', label: 'Unpaid' }, { value: 'paid', label: 'Paid' }]} />
          <Field label="Notes" value={notes} onChangeText={setNotes} maxLength={500} style={{ marginTop: 12 }} />
          <Button title="Save changes" busy={busy} onPress={() => run(async () => {
            const amount = Number(fare);
            if (!Number.isFinite(amount) || amount < 0) throw new Error('Enter the final fare as a number');
            setR(await api.patch(`/admin/rides/${r.id}`, { fareFinal: amount, paymentStatus: pay, notes }));
          })} />
        </Card>
      ) : null}

      {picking ? (
        drivers.data ? (
          <DriverPicker drivers={drivers.data} onClose={() => setPicking(false)} onPick={async (d) => {
            setPicking(false);
            run(async () => setR(await api.post(`/admin/rides/${r.id}/assign`, { driverId: d.id })));
          }} />
        ) : null
      ) : null}
    </Sheet>
  );
}

const DRIVER_STATE = { online: ['Free', 'good'], busy: ['On a trip', 'warn'], offline: ['Offline', 'plain'] };

// Approved drivers, free ones first.
export function DriverPicker({ drivers, onPick, onClose }) {
  const items = drivers.filter((d) => d.approved).sort((a, b) => ['online', 'busy', 'offline'].indexOf(a.status) - ['online', 'busy', 'offline'].indexOf(b.status));
  return (
    <PickList
      title="Choose a driver"
      items={items}
      onPick={onPick}
      onClose={onClose}
      empty="No approved drivers yet. Approve one in the Drivers tab."
      search={(d, q) => `${d.name} ${d.vehicleNumber} ${d.phone}`.toLowerCase().includes(q)}
      render={(d) => {
        const [text, tone] = DRIVER_STATE[d.status] || [d.status, 'plain'];
        return (
          <>
            <View style={s.between}><Text style={s.who}>{d.name}</Text><Pill text={text} tone={tone} /></View>
            <Muted>{d.vehicleNumber} · {d.vehicleModel || d.vehicleType}</Muted>
          </>
        );
      }}
    />
  );
}

/* ------------------------------------------------------------ phone booking */

// Searches places as the office types, and reports the chosen one as { lat, lng, address }.
function PlaceField({ label, place, onPick }) {
  const [text, setText] = useState(place?.address || '');
  const [results, setResults] = useState(null);
  const [err, setErr] = useState('');
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const type = (v) => {
    setText(v);
    onPick(null);
    clearTimeout(timer.current);
    if (v.trim().length < 3) return setResults(null);
    timer.current = setTimeout(async () => {
      try {
        setResults(await api.get(`/places/search?q=${encodeURIComponent(v.trim())}`));
        setErr('');
      } catch (e) {
        setErr(e.message);
      }
    }, 400);
  };
  const choose = (p) => {
    const address = p.address.toLowerCase().includes(p.name.toLowerCase()) ? p.address : `${p.name}, ${p.address}`;
    setText(address);
    setResults(null);
    onPick({ lat: p.lat, lng: p.lng, address });
  };
  return (
    <View>
      <Field label={label} value={text} onChangeText={type} placeholder="Type a place or landmark" style={{ marginBottom: 4 }} />
      {place ? <Muted style={{ color: C.green, marginBottom: 8 }}>✓ Location set</Muted> : null}
      {err ? <Muted style={{ color: C.alert }}>{err}</Muted> : null}
      {results ? (
        results.length ? results.map((p, i) => (
          <Pressable key={i} onPress={() => choose(p)} style={s.result}>
            <Text style={s.who}>{p.name}</Text>
            <Muted numberOfLines={1}>{p.address}</Muted>
          </Pressable>
        )) : <Muted style={{ marginBottom: 8 }}>No matches. Try another spelling.</Muted>
      ) : null}
    </View>
  );
}

// "2027-03-31 14:30" as Indian time, sent to the server as a full timestamp.
function istToIso(text) {
  const m = text.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})$/);
  if (!m) throw new Error('Pickup time must look like 2027-03-31 14:30');
  return `${m[1]}T${m[2].padStart(2, '0')}:${m[3]}:00+05:30`;
}

function BookingSheet({ onClose, onCreated }) {
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [pickup, setPickup] = useState(null);
  const [drop, setDrop] = useState(null);
  const [trip, setTrip] = useState('local');
  const [round, setRound] = useState(false);
  const [days, setDays] = useState('1');
  const [when, setWhen] = useState('now');
  const [at, setAt] = useState('');
  const [vehicle, setVehicle] = useState(''); // '' = any
  const [dispatch, setDispatch] = useState('auto'); // auto | hold | driver
  const [driver, setDriver] = useState(null);
  const [pickingDriver, setPickingDriver] = useState(false);
  const [notes, setNotes] = useState('');
  const [est, setEst] = useState(null);
  const [estErr, setEstErr] = useState('');
  const [busy, setBusy] = useState(false);

  const drivers = useLoad(() => api.get('/admin/drivers'), []);
  const dayCount = Math.max(1, Math.min(15, parseInt(days, 10) || 1));
  const scheduledAt = () => (when === 'later' ? istToIso(at) : undefined);

  // Price the trip whenever the route or trip type changes.
  useEffect(() => {
    setEst(null);
    setEstErr('');
    if (!pickup || !drop) return undefined;
    let stale = false;
    const id = setTimeout(async () => {
      try {
        const body = { pickup, drop, tripType: trip, roundTrip: round, days: dayCount };
        if (when === 'later' && /^\d{4}-\d{2}-\d{2}[ T]\d{1,2}:\d{2}$/.test(at.trim())) body.scheduledAt = istToIso(at);
        const e = await api.post('/admin/estimate', body);
        if (!stale) setEst(e);
      } catch (e) {
        if (!stale) setEstErr(e.message);
      }
    }, 300);
    return () => {
      stale = true;
      clearTimeout(id);
    };
  }, [pickup, drop, trip, round, dayCount, when, at]);

  async function create() {
    setBusy(true);
    const ok = await attempt(async () => {
      if (phone.replace(/\D/g, '').length < 10) throw new Error('Enter the customer\'s 10-digit phone number');
      if (!pickup || !drop) throw new Error('Choose the pickup and drop from the search results');
      if (dispatch === 'driver' && !driver) throw new Error('Choose the driver, or pick another dispatch option');
      await api.post('/admin/rides', {
        customerPhone: phone,
        customerName: name.trim() || undefined,
        pickup,
        drop,
        tripType: trip,
        roundTrip: round,
        days: dayCount,
        vehicleType: vehicle || undefined,
        scheduledAt: scheduledAt(),
        notes: notes.trim() || undefined,
        autoDispatch: dispatch === 'auto',
        driverId: dispatch === 'driver' ? driver.id : undefined,
      });
    });
    setBusy(false);
    if (ok) onCreated();
  }

  return (
    <Sheet title="New phone booking" onClose={onClose} footer={<Button kind="plate" title="Book the ride" onPress={create} busy={busy} />}>
      <Field label="Customer phone" value={phone} onChangeText={setPhone} keyboardType="phone-pad" maxLength={13} placeholder="98765 43210" />
      <Field label="Customer name (optional)" value={name} onChangeText={setName} maxLength={80} />
      <PlaceField label="Pickup" place={pickup} onPick={setPickup} />
      <PlaceField label="Drop" place={drop} onPick={setDrop} />

      <Seg value={trip} onChange={setTrip} options={[{ value: 'local', label: 'Local' }, { value: 'outstation', label: 'Outstation' }]} />
      <Seg value={round ? 'round' : 'one'} onChange={(v) => setRound(v === 'round')} options={[{ value: 'one', label: 'One way' }, { value: 'round', label: 'Round trip' }]} />
      {trip === 'outstation' ? <Field label="Days (1 to 15)" value={days} onChangeText={setDays} keyboardType="number-pad" maxLength={2} /> : null}

      <Seg value={when} onChange={setWhen} options={[{ value: 'now', label: 'Pick up now' }, { value: 'later', label: 'Schedule' }]} />
      {when === 'later' ? <Field label="Pickup time (Indian time)" value={at} onChangeText={setAt} placeholder="2027-03-31 14:30" /> : null}

      <Heading>Fare and vehicle</Heading>
      {estErr ? <Muted style={{ color: C.alert }}>{estErr}</Muted> : null}
      {!est && !estErr ? <Muted>{pickup && drop ? 'Working out the fare…' : 'Choose pickup and drop to see fares.'}</Muted> : null}
      {est ? (
        <>
          <Muted>{est.distanceKm} km · about {est.durationMin} min{est.routeSource === 'estimate' ? ' (straight-line estimate)' : ''}</Muted>
          <Row onPress={() => setVehicle('')} style={vehicle === '' && s.on}><Text style={s.who}>Any available vehicle</Text><Muted>The nearest driver of any type</Muted></Row>
          {est.options.map((o) => (
            <Row key={o.vehicleType} onPress={() => setVehicle(o.vehicleType)} style={vehicle === o.vehicleType && s.on}>
              <View style={s.between}><Text style={s.who}>{o.label} · {o.seats} seats</Text><Text style={s.fare}>{inr(o.fare)}</Text></View>
            </Row>
          ))}
        </>
      ) : null}

      <Heading>Dispatch</Heading>
      <Seg value={dispatch} onChange={setDispatch} options={[{ value: 'auto', label: 'Auto' }, { value: 'driver', label: 'Pick driver' }, { value: 'hold', label: 'Hold' }]} />
      <Muted>
        {dispatch === 'auto' ? 'Offered to the nearest online driver first, then to the rest.' : dispatch === 'driver' ? 'Goes straight to the driver you choose.' : 'Waits under “Needs a driver” until you assign it.'}
      </Muted>
      {dispatch === 'driver' ? <Button kind="plain" title={driver ? `${driver.name} · ${driver.vehicleNumber}` : 'Choose a driver'} onPress={() => setPickingDriver(true)} /> : null}
      <Field label="Notes (optional)" value={notes} onChangeText={setNotes} maxLength={500} />
      {pickingDriver && drivers.data ? <DriverPicker drivers={drivers.data} onClose={() => setPickingDriver(false)} onPick={(d) => { setDriver(d); setPickingDriver(false); }} /> : null}
    </Sheet>
  );
}

const s = StyleSheet.create({
  headBtn: { minHeight: 42, paddingHorizontal: 14 },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stat: { flexGrow: 1, flexBasis: '30%', backgroundColor: C.fill, borderRadius: 12, padding: 10 },
  statN: { fontSize: 20, fontWeight: '800' },
  search: { minHeight: 48, borderRadius: 12, paddingHorizontal: 14, fontSize: 16, color: C.ink, backgroundColor: C.fill },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  id: { fontSize: 13, color: C.muted, fontWeight: '700' },
  who: { fontSize: 15, fontWeight: '700', color: C.ink },
  addr: { fontSize: 14, color: C.ink2 },
  fare: { fontSize: 16, fontWeight: '800', color: C.ink },
  link: { fontSize: 15, fontWeight: '700', color: C.focus },
  result: { backgroundColor: C.fill, borderRadius: 10, padding: 10, marginBottom: 6 },
  on: { borderColor: C.ink, borderWidth: 2 },
});
