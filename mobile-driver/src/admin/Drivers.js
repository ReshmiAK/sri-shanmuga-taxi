import React, { useState } from 'react';
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { api } from '../api';
import { C, stamp } from '../theme';
import { Button, Card, Chip, Field, Muted } from '../components/ui';
import { DOCS, DocRows, Empty, Heading, KV, Loading, PickList, Pill, Row, Screen, Sheet, attempt, dateOnly, useLiveEvents, useLoad } from './kit';

const STATE = { online: ['Online', 'good'], busy: ['On a trip', 'warn'], offline: ['Offline', 'plain'] };
// Where a driver stands with the manager: pending (never reviewed), approved, rejected (turned down at the
// first review) or suspended (approved once, then stopped).
const REVIEW = { pending: ['Pending review', 'warn'], rejected: ['Rejected', 'bad'], suspended: ['Suspended', 'bad'] };
const reviewPill = (d) =>
  d.reviewStatus === 'pending' && !d.submittedAt ? ['Applying', 'plain'] : REVIEW[d.reviewStatus] || STATE[d.status] || [d.status, 'plain'];
const FILTERS = [['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['suspended', 'Suspended'], ['all', 'All']];
const today = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10); // Indian date
const expiryTone = (d) => (!d ? 'bad' : d < today() ? 'bad' : d < new Date(Date.now() + 36 * 86400000).toISOString().slice(0, 10) ? 'warn' : 'good');
export const Expiry = ({ label, date }) => <Pill text={`${label} ${date ? dateOnly(date) : 'not set'}`} tone={expiryTone(date)} />;

export function Drivers() {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState(null); // null = pending ones if there are any, otherwise everyone
  const [openId, setOpenId] = useState(null);
  const list = useLoad(() => api.get('/admin/drivers'), [], 20000);
  useLiveEvents('driver:status,driver:auto_suspended', list.reload);
  useLiveEvents('driver:applied', (_e, p) => {
    list.reload();
    Alert.alert(p?.resubmitted ? 'Application sent again' : 'New driver application', `${p?.name || 'A driver'} has sent an application to review.`);
  });

  const all = list.data || [];
  const count = (key) => (key === 'all' ? all.length : all.filter((d) => d.reviewStatus === key).length);
  const pending = count('pending');
  const active = filter ?? (pending ? 'pending' : 'all');
  const shown = all
    .filter((d) => active === 'all' || d.reviewStatus === active)
    .filter((d) => !q.trim() || `${d.name} ${d.phone} ${d.vehicleNumber}`.toLowerCase().includes(q.trim().toLowerCase()));
  const current = all.find((d) => d.id === openId);

  return (
    <Screen title="Drivers">
      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 4, gap: 12 }}>
        {pending ? <Muted style={{ color: C.orange, fontWeight: '700' }}>{pending} new driver{pending > 1 ? 's are' : ' is'} waiting for your decision</Muted> : null}
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          {FILTERS.map(([key, label]) => <Chip key={key} label={`${label} (${count(key)})`} on={active === key} onPress={() => setFilter(key)} />)}
        </ScrollView>
        <TextInput value={q} onChangeText={setQ} placeholder="Search name, phone or vehicle number" placeholderTextColor="#98a2b3" style={s.search} />
        {list.data ? (
          shown.length === 0 ? <Empty>No drivers here.</Empty> : shown.map((d) => <DriverRow key={d.id} d={d} onPress={() => setOpenId(d.id)} />)
        ) : (
          <Loading err={list.err} />
        )}
      </ScrollView>
      {current ? <DriverSheet driver={current} onClose={() => setOpenId(null)} onChanged={list.reload} /> : null}
    </Screen>
  );
}

function DriverRow({ d, onPress }) {
  const [text, tone] = reviewPill(d);
  return (
    <Row onPress={onPress}>
      <View style={s.between}>
        <Text style={s.name}>{d.name}</Text>
        <Pill text={text} tone={tone} />
      </View>
      <Muted>{d.phone} · {d.vehicleNumber || 'no vehicle'}{d.vehicleModel ? ` · ${d.vehicleModel}` : ''}</Muted>
      <Muted>{d.tripsToday} trip{d.tripsToday === 1 ? '' : 's'} today{d.rating ? ` · ★ ${d.rating}` : ''}{d.cancelsToday ? ` · ${d.cancelsToday} cancel${d.cancelsToday > 1 ? 's' : ''} today` : ''}</Muted>
    </Row>
  );
}

/* ------------------------------------------------------------- one driver */

function DriverSheet({ driver: d, onClose, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [changingVehicle, setChangingVehicle] = useState(false);
  const events = useLoad(() => api.get(`/admin/drivers/${d.id}/events`), [d.reviewStatus, d.vehicleId]);
  const free = useLoad(() => (changingVehicle ? api.get('/admin/vehicles?free=1') : Promise.resolve(null)), [changingVehicle]);

  const patch = async (body) => {
    setBusy(true);
    const ok = await attempt(() => api.patch(`/admin/drivers/${d.id}`, body));
    setBusy(false);
    if (ok) onChanged();
    return ok;
  };
  const pathFor = (doc) => (doc.owner === 'driver' ? `/admin/drivers/${d.id}/documents/${doc.kind}` : `/admin/vehicles/${d.vehicleId}/documents/${doc.kind}`);
  const [text, tone] = reviewPill(d);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');

  return (
    <Sheet title={d.name} onClose={onClose}>
      <View style={s.between}>
        <Pill text={d.approved ? `Approved · ${text}` : text} tone={tone} />
        {d.rating ? <Muted>★ {d.rating}</Muted> : null}
      </View>

      {/* Only the manager decides: approve or reject at the first review, then suspend or reinstate later. */}
      <Card style={{ gap: 10 }}>
        <Heading>Manager decision</Heading>
        {d.reviewStatus === 'pending' ? (
          <>
            <Muted>{d.submittedAt ? 'This driver sent their application: check their photo and licence below.' : 'This driver has registered but not finished the application yet.'} Allocate a company vehicle (its RC and insurance are kept in the Vehicles tab), then approve or turn the driver down. Approval needs all four documents, the licence number, and nothing expired.</Muted>
            <Button kind="plate" title="Approve this driver" busy={busy} onPress={() => patch({ approved: true })} />
            {!rejecting ? <Button kind="danger" title="Reject this driver" onPress={() => setRejecting(true)} /> : null}
          </>
        ) : null}
        {d.reviewStatus === 'rejected' ? (
          <>
            <Muted>Rejected{d.rejectReason ? `: ${d.rejectReason}` : ''}. The driver cannot go online. You can still approve them if you change your mind.</Muted>
            <Button kind="plate" title="Approve instead" busy={busy} onPress={() => patch({ approved: true })} />
          </>
        ) : null}
        {d.reviewStatus === 'approved' ? (
          <Button kind="danger" title="Suspend this driver" busy={busy} onPress={() => patch({ approved: false })} />
        ) : null}
        {d.reviewStatus === 'suspended' ? (
          <>
            <Muted>Suspended (an expired document, too many cancellations, or you stopped them). Fix the cause, then approve again.</Muted>
            <Button kind="plate" title="Approve again" busy={busy} onPress={() => patch({ approved: true })} />
          </>
        ) : null}
        {rejecting ? (
          <>
            <Field label="Reason shown to the driver (optional)" value={reason} onChangeText={setReason} maxLength={200} placeholder="For example: licence photo is not clear" />
            <Button kind="danger" title="Confirm reject" busy={busy} onPress={async () => { if (await patch({ rejected: true, rejectReason: reason.trim() || undefined })) setRejecting(false); }} />
            <Button kind="ghost" title="Keep waiting" onPress={() => setRejecting(false)} />
          </>
        ) : null}
      </Card>

      <Card style={{ gap: 10 }}>
        <KV k="Phone"><Pressable onPress={() => Linking.openURL(`tel:${d.phone}`)}><Text style={s.link}>{d.phone}</Text></Pressable></KV>
        <KV k="Licence no.">{d.licenceNo || 'Not entered'}</KV>
        <KV k="Vehicle">{d.vehicleNumber ? `${d.vehicleNumber} · ${d.vehicleModel || d.vehicleType}` : 'None allocated'}</KV>
        <KV k="Expiry dates">
          <View style={{ gap: 4, alignItems: 'flex-end' }}>
            <Expiry label="Licence" date={d.licenceExpiry} />
            <Expiry label="RC" date={d.rcExpiry} />
            <Expiry label="Insurance" date={d.insuranceExpiry} />
          </View>
        </KV>
        <KV k="Trips today">{String(d.tripsToday)}</KV>
        <KV k="Cancels today">{String(d.cancelsToday)}</KV>
      </Card>

      <Heading>Documents</Heading>
      <DocRows readOnly docs={DOCS.filter((x) => x.owner === 'driver' || d.vehicleId)} has={d.documents || []} pathFor={pathFor} onChanged={onChanged} />

      <Heading>Vehicle</Heading>
      <Button kind="plain" title={d.vehicleId ? 'Move to another vehicle' : 'Allocate a vehicle'} onPress={() => setChangingVehicle(true)} />
      <Muted>The company gives each driver one vehicle. If the new one is missing a document or has expired, the driver is suspended until it is fixed.</Muted>

      <Heading>History</Heading>
      {events.data ? (
        events.data.length === 0 ? <Muted>Nothing yet.</Muted> : events.data.map((e, i) => (
          <Muted key={i}>{stamp(e.at)} · {e.action.replace('_', ' ')}{e.note ? ` (${e.note})` : ''}{e.adminName ? ` · ${e.adminName}` : ''}</Muted>
        ))
      ) : <Loading err={events.err} />}

      {changingVehicle && free.data ? (
        <PickList
          title="Choose a free vehicle"
          items={free.data}
          empty="No free vehicles. Add one in the Vehicles tab first."
          onClose={() => setChangingVehicle(false)}
          onPick={async (v) => { setChangingVehicle(false); await patch({ vehicleId: v.id }); }}
          render={(v) => (<><Text style={s.name}>{v.vehicleNumber}</Text><Muted>{v.vehicleModel || v.vehicleType} · {v.seats} seats</Muted></>)}
        />
      ) : null}
    </Sheet>
  );
}

const s = StyleSheet.create({
  search: { minHeight: 48, borderRadius: 12, paddingHorizontal: 14, fontSize: 16, color: C.ink, backgroundColor: C.fill },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  name: { fontSize: 16, fontWeight: '800', color: C.ink },
  link: { fontSize: 15, fontWeight: '700', color: C.focus },
});
