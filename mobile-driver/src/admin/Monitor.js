import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { api } from '../api';
import { C, inr, stamp } from '../theme';
import { Card, Muted } from '../components/ui';
import { LiveMap } from '../components/LiveMap';
import { useSession } from '../session';
import { useRoutePath } from '../useRoutePath';
import { Empty, Heading, KV, Loading, Pill, Row, Screen, Sheet, useLiveEvents, useLoad } from './kit';

// The manager's view of the day: the rides going on right now and the drivers who are active today.
// It is read-only. Taking bookings and assigning rides is not the manager's job.

const LIVE = 'requested,assigned,arrived,started';
const STATUS = {
  requested: ['Looking for a driver', 'bad'],
  assigned: ['Driver on the way', 'warn'],
  arrived: ['Driver arrived', 'warn'],
  started: ['On trip', 'dark'],
};
const DRIVER = { busy: ['On a trip', 'warn'], online: ['Online, free', 'good'], offline: ['Was online today', 'plain'] };

// The Indian calendar day (IST) of a timestamp.
const istDay = (t) => new Date(new Date(t).getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

export function Monitor({ onOpenDrivers }) {
  const [open, setOpen] = useState(null);
  const rides = useLoad(() => api.get(`/admin/rides?status=${LIVE}&limit=100`), [], 10000);
  const drivers = useLoad(() => api.get('/admin/drivers'), [], 15000);
  useLiveEvents('ride:update,ride:unassigned,driver:status,driver:applied', () => {
    rides.reload();
    drivers.reload();
  });

  const today = istDay(Date.now());
  const all = drivers.data || [];
  // Approved drivers who are online or on a trip now, or were seen or drove today.
  const active = all
    .filter((d) => d.approved && (d.status !== 'offline' || d.tripsToday > 0 || (d.lastSeen && istDay(d.lastSeen) === today)))
    .sort((a, b) => ['busy', 'online', 'offline'].indexOf(a.status) - ['busy', 'online', 'offline'].indexOf(b.status));
  const waiting = all.filter((d) => d.reviewStatus === 'pending' && d.submittedAt).length;
  const ongoing = rides.data || [];
  const lookingFor = ongoing.filter((r) => r.status === 'requested').length;

  return (
    <Screen title="Today">
      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 4, gap: 12 }}>
        {waiting ? (
          <Pressable onPress={onOpenDrivers} style={s.banner}>
            <Text style={s.bannerText}>{waiting} new driver{waiting > 1 ? 's are' : ' is'} waiting for your decision</Text>
            <Text style={s.bannerGo}>Review</Text>
          </Pressable>
        ) : null}

        <View style={s.stats}>
          <Stat n={ongoing.length - lookingFor} label="Rides going on" />
          <Stat n={lookingFor} label="Waiting for a driver" tone={lookingFor ? C.alert : C.ink} />
          <Stat n={active.length} label="Drivers active today" />
          <Stat n={active.filter((d) => d.status === 'online').length} label="Free now" />
        </View>

        <Heading>Rides going on</Heading>
        {rides.data ? (
          ongoing.length === 0 ? <Empty>No rides going on right now.</Empty> : ongoing.map((r) => <RideRow key={r.id} ride={r} onPress={() => setOpen(r)} />)
        ) : (
          <Loading err={rides.err} />
        )}

        <Heading>Drivers active today</Heading>
        {drivers.data ? (
          active.length === 0 ? <Empty>No driver has been active today.</Empty> : active.map((d) => <DriverRow key={d.id} d={d} />)
        ) : (
          <Loading err={drivers.err} />
        )}
      </ScrollView>
      {open ? <RideInfo ride={open} onClose={() => setOpen(null)} /> : null}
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
        <Text style={s.id}>Ride #{r.id} · {stamp(r.startedAt || r.assignedAt || r.createdAt)}</Text>
        <Pill text={label} tone={tone} />
      </View>
      <Text numberOfLines={1} style={s.addr}>{r.pickupAddress}</Text>
      <Text numberOfLines={1} style={s.addr}>→ {r.dropAddress}</Text>
      <View style={s.between}>
        <Muted>{r.driverName ? `${r.driverName} · ${r.vehicleNumber}` : 'No driver yet'}</Muted>
        <Text style={s.fare}>{inr(r.fareEstimate)}</Text>
      </View>
    </Row>
  );
}

function DriverRow({ d }) {
  const [text, tone] = DRIVER[d.status] || [d.status, 'plain'];
  return (
    <Row>
      <View style={s.between}>
        <Text style={s.name}>{d.name}</Text>
        <Pill text={text} tone={tone} />
      </View>
      <Muted>{d.vehicleNumber || 'No vehicle'}{d.vehicleModel ? ` · ${d.vehicleModel}` : ''}</Muted>
      <Muted>
        {d.tripsToday} trip{d.tripsToday === 1 ? '' : 's'} today{d.rating ? ` · ★ ${d.rating}` : ''}
        {d.lastSeen ? ` · last seen ${stamp(d.lastSeen)}` : ''}
      </Muted>
    </Row>
  );
}

// Everything about one ride, to look at. There is nothing to press here.
function RideInfo({ ride: first, onClose }) {
  const [r, setR] = useState(first);
  useLiveEvents('ride:update', (_e, p) => p?.id === r.id && setR(p));
  const [label, tone] = STATUS[r.status] || [r.status === 'completed' ? 'Completed' : r.status === 'cancelled' ? 'Cancelled' : r.status, r.status === 'completed' ? 'good' : 'plain'];
  return (
    <Sheet title={`Ride #${r.id}`} onClose={onClose}>
      <Pill text={label} tone={tone} />
      <RideMap ride={r} />
      <Card style={{ gap: 10 }}>
        <KV k="Customer">{r.customerName || 'Customer'}</KV>
        <KV k="Pickup">{r.pickupAddress}</KV>
        <KV k="Drop">{r.dropAddress}</KV>
        <KV k="Trip">{`${r.tripType === 'outstation' ? `Outstation, ${r.days} day${r.days > 1 ? 's' : ''}` : 'Local'}${r.roundTrip ? ', round trip' : ''}`}</KV>
        <KV k="Fare">{inr(r.fareEstimate)}</KV>
        <KV k="Payment">{r.paymentMethod === 'upi' ? 'UPI' : 'Cash'}</KV>
        <KV k="Booked">{stamp(r.createdAt)}</KV>
        {r.assignedAt ? <KV k="Driver assigned">{stamp(r.assignedAt)}</KV> : null}
        {r.startedAt ? <KV k="Trip started">{stamp(r.startedAt)}</KV> : null}
      </Card>
      <Card style={{ gap: 10 }}>
        <Heading>Driver</Heading>
        {r.driverName ? (
          <>
            <KV k="Name">{r.driverName}</KV>
            <KV k="Vehicle">{`${r.vehicleNumber || ''} ${r.vehicleModel || ''}`.trim()}</KV>
          </>
        ) : (
          <Muted>No driver has accepted yet.</Muted>
        )}
      </Card>
    </Sheet>
  );
}

// The ride on a map: pickup, drop, the driver moving in real time, and the road route. The driver's
// position arrives over the live connection (the same events the customer gets), so nothing is polled.
function RideMap({ ride: r }) {
  const { subscribe } = useSession();
  const mapRef = useRef(null);
  const [pos, setPos] = useState(r.driverLat != null ? { lat: r.driverLat, lng: r.driverLng } : null);

  useEffect(
    () => subscribe((event, p) => event === 'driver:location' && r.driverId && p.driverId === r.driverId && setPos({ lat: p.lat, lng: p.lng })),
    [subscribe, r.driverId]
  );

  const pickup = { lat: r.pickupLat, lng: r.pickupLng };
  const drop = { lat: r.dropLat, lng: r.dropLng };
  const withDriver = ['assigned', 'arrived', 'started'].includes(r.status) && pos;
  // The line on the road: driver to pickup while they come, driver to drop on the trip, pickup to drop while waiting.
  let from = pickup;
  let to = drop;
  if (r.status === 'assigned' || r.status === 'arrived') [from, to] = [pos, pickup];
  else if (r.status === 'started') [from, to] = [pos || pickup, drop];
  const path = useRoutePath(from, to);

  const markers = [
    { id: 'pickup', lat: pickup.lat, lng: pickup.lng, kind: 'pickup' },
    { id: 'drop', lat: drop.lat, lng: drop.lng, kind: 'drop' },
    ...(withDriver ? [{ id: 'driver', lat: pos.lat, lng: pos.lng, kind: 'driver', label: r.driverName || '' }] : []),
  ];

  // Frame everything when the ride changes stage or the driver's first position arrives, but not on every
  // GPS tick, so the manager can still pan and zoom.
  const stage = `${r.status}:${withDriver ? 'driver' : 'none'}`;
  useEffect(() => {
    const id = setTimeout(() => {
      const pts = [pickup, drop, ...(withDriver ? [pos] : [])];
      mapRef.current?.fit(pts, { top: 50, bottom: 50 });
    }, 500);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, r.id]);

  const target = r.status === 'started' ? 'the drop' : 'the pickup';
  return (
    <View>
      <View style={s.map}>
        <LiveMap ref={mapRef} markers={markers} route={path?.points} />
      </View>
      <Muted style={{ marginTop: 6 }}>
        {withDriver
          ? `Live: ${r.driverName || 'the driver'} is moving${path ? `, about ${path.durationMin} min and ${path.distanceKm} km to ${target}` : ''}.`
          : r.status === 'requested' ? 'Waiting for a driver. The route from pickup to drop is shown.' : 'No live position from the driver yet.'}
      </Muted>
    </View>
  );
}

const s = StyleSheet.create({
  map: { height: 320, borderRadius: 14, overflow: 'hidden', backgroundColor: '#eef0f3' },
  banner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, backgroundColor: '#FFF7E0', borderWidth: 1, borderColor: '#F0D58A', borderRadius: 14, padding: 14 },
  bannerText: { flex: 1, fontSize: 15, fontWeight: '700', color: C.ink },
  bannerGo: { fontSize: 15, fontWeight: '800', color: C.focus },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stat: { flexGrow: 1, flexBasis: '45%', backgroundColor: C.fill, borderRadius: 12, padding: 12 },
  statN: { fontSize: 24, fontWeight: '800' },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  id: { fontSize: 13, color: C.muted, fontWeight: '700' },
  addr: { fontSize: 14, color: C.ink2 },
  name: { fontSize: 16, fontWeight: '800', color: C.ink },
  fare: { fontSize: 16, fontWeight: '800', color: C.ink },
});
