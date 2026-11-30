/* Dispatcher panel for Sri Shanmuga Call Taxi & Cars. Plain JavaScript, no build step. */
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const inr = (n) => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
const fmtDT = (iso) =>
  iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
const ago = (iso) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
const km = (a, b) => {
  const r = (d) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
const today = () => new Date().toISOString().slice(0, 10);

const S = {
  token: sessionStorage.getItem('tk'),
  role: sessionStorage.getItem('role'), // 'admin' (the manager) or 'dispatcher'
  dispatchers: [],
  rides: new Map(), // live rides only
  drivers: [], // from /admin/drivers
  vehicles: [], // from /admin/vehicles
  fares: [],
  dash: {},
  sel: null, // selected ride id
  alerts: new Set(), // rides nobody accepted
  est: null,
  pick: null, // 'pickup' | 'drop' while choosing on the map
  lastReport: null,
};
const F = { pickup: null, drop: null, trip: 'local' }; // booking form state
const ACTIVE = ['assigned', 'arrived', 'started'];

/* ------------------------------------------------------------------ basics */

let toastTimer;
function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), isErr ? 6000 : 3000);
}

async function call(method, path, body) {
  const res = await fetch('/api' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(S.token ? { Authorization: 'Bearer ' + S.token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (res.status === 401 && S.token) {
    logout();
    throw new Error('Session ended. Please log in again.');
  }
  if (!res.ok) throw new Error(data?.error || `Error ${res.status}`);
  return data;
}

function beep() {
  try {
    const c = S.audio;
    if (!c) return;
    const o = c.createOscillator();
    const g = c.createGain();
    o.frequency.value = 880;
    g.gain.value = 0.08;
    o.connect(g);
    g.connect(c.destination);
    o.start();
    o.stop(c.currentTime + 0.25);
  } catch {}
}

const vehLabel = (type) => S.fares.find((f) => f.vehicleType === type)?.label || type;
const plate = (n) => `<span class="plate">${esc(n)}</span>`;

/* ------------------------------------------------------------------- login */

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#lg-err').textContent = '';
  try {
    S.audio = S.audio || new (window.AudioContext || window.webkitAudioContext)();
  } catch {}
  try {
    const r = await call('POST', '/auth/admin-login', { phone: $('#lg-phone').value, password: $('#lg-pass').value });
    S.token = r.token;
    S.role = r.user.role;
    sessionStorage.setItem('tk', r.token);
    sessionStorage.setItem('role', r.user.role);
    await startApp();
  } catch (err) {
    $('#lg-err').textContent = err.message;
  }
});

function logout() {
  sessionStorage.removeItem('tk');
  sessionStorage.removeItem('role');
  S.token = null;
  if (S.socket) S.socket.disconnect();
  location.reload();
}
$('#logout').addEventListener('click', logout);

/* ------------------------------------------------------------------- start */

// Each role sees only its own tabs and controls. The server enforces the same limits whatever this page shows.
const isAdmin = () => S.role === 'admin';
function applyRole() {
  document.body.classList.remove('role-admin', 'role-dispatcher');
  document.body.classList.add('role-' + S.role);
  $('#who').textContent = isAdmin() ? 'Manager' : 'Dispatch';
  $$('#tabs button').forEach((b) => (b.hidden = !!b.dataset.roles && !b.dataset.roles.split(',').includes(S.role)));
  $('#tabs button[data-tab="desk"]').textContent = isAdmin() ? 'Live view' : 'Desk';
  $('#role-note').hidden = !isAdmin();
}

async function startApp() {
  $('#login').hidden = true;
  $('#app').hidden = false;
  applyRole();
  initMap();
  await Promise.all([loadFares(), loadDrivers(), isAdmin() ? loadVehicles() : null, loadLiveRides(), loadDash()]);
  connectSocket();
  setInterval(loadDash, 30000);
  setInterval(() => {
    renderQueue();
    renderDriverMarkers();
  }, 30000);
  setTimeout(() => S.map.invalidateSize(), 50);
}

async function loadFares() {
  // The admin keeps the full rate cards. A dispatcher only needs the live ones, to quote and book.
  S.fares = isAdmin() ? await call('GET', '/admin/fares') : (await call('GET', '/fares')).map((f) => ({ ...f, active: true }));
  const active = S.fares.filter((f) => f.active);
  const sel = $('#bk-veh');
  const keep = sel.value;
  sel.innerHTML = active.map((f) => `<option value="${esc(f.vehicleType)}">${esc(f.label)} · ${f.seats} seats</option>`).join('');
  if (keep) sel.value = keep;
  $('#vh-type').innerHTML = S.fares.map((f) => `<option value="${esc(f.vehicleType)}">${esc(f.label)}</option>`).join('');
}

async function loadDrivers() {
  S.drivers = await call('GET', '/admin/drivers');
  renderDriverMarkers();
  renderDriverSelect();
  renderTop();
  renderQueue();
  if (!$('#tab-drivers').hidden) renderDriversTable();
  if (isAdmin()) loadVehicles().catch(() => {}); // allocations change when drivers do
}

async function loadLiveRides() {
  const list = await call('GET', '/admin/rides?status=scheduled,requested,assigned,arrived,started&limit=200');
  S.rides = new Map(list.map((r) => [r.id, r]));
  renderQueue();
  renderTop();
}

async function loadDash() {
  try {
    S.dash = await call('GET', '/admin/dashboard');
    renderTop();
  } catch {}
}

function connectSocket() {
  const s = io({ auth: { token: S.token } });
  S.socket = s;
  s.on('ride:update', (r) => {
    const prev = S.rides.get(r.id);
    if (['completed', 'cancelled'].includes(r.status)) {
      S.rides.delete(r.id);
      S.alerts.delete(r.id);
      loadDash();
      if (r.status === 'cancelled' && r.cancelledBy === 'customer') toast(`Ride #${r.id} was cancelled by the customer`);
    } else {
      S.rides.set(r.id, r);
      if (r.status !== 'requested') S.alerts.delete(r.id);
      if (!prev && r.source === 'app') {
        beep();
        toast(`New app booking #${r.id}`);
      }
    }
    renderQueue();
    renderTop();
    renderRideMarkers();
    if (['assigned', 'completed', 'cancelled'].includes(r.status)) loadDrivers();
  });
  s.on('ride:unassigned', ({ rideId }) => {
    S.alerts.add(rideId);
    beep();
    toast(`Ride #${rideId} needs a driver`, true);
    renderQueue();
  });
  s.on('driver:location', (p) => {
    const d = S.drivers.find((x) => x.id === p.driverId);
    if (!d) return loadDrivers();
    Object.assign(d, { lat: p.lat, lng: p.lng, status: p.status, lastSeen: new Date().toISOString() });
    renderDriverMarkers();
  });
  s.on('driver:status', () => loadDrivers());
  s.on('driver:auto_suspended', ({ name }) => toast(`${name || 'A driver'} was suspended for cancelling too many rides today`, true));
  s.on('connect_error', () => toast('Live updates disconnected. Retrying…', true));
}

/* --------------------------------------------------------------------- map */

const DHARMAPURI = [12.1277, 78.1579];
function initMap() {
  if (S.map) return;
  S.map = L.map('map').setView(DHARMAPURI, 12);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© OpenStreetMap contributors',
  }).addTo(S.map);
  S.driverLayer = L.layerGroup().addTo(S.map);
  S.rideLayer = L.layerGroup().addTo(S.map);
  S.formLayer = L.layerGroup().addTo(S.map);
  S.markers = new Map();
  S.map.on('click', onMapClick);
}

function renderDriverMarkers() {
  if (!S.map) return;
  const seen = new Set();
  for (const d of S.drivers) {
    if (d.lat == null || d.lng == null || d.status === 'offline') continue;
    seen.add(d.id);
    const stale = d.lastSeen && Date.now() - new Date(d.lastSeen) > 5 * 60000;
    const icon = L.divIcon({
      className: '',
      iconSize: [0, 0],
      html: `<div class="mk ${esc(d.status)}${stale ? ' stale' : ''}">${plate(d.vehicleNumber)}</div>`,
    });
    let m = S.markers.get(d.id);
    if (!m) {
      m = L.marker([d.lat, d.lng], { icon }).addTo(S.driverLayer);
      m.bindTooltip('', { direction: 'top', offset: [0, -24] });
      S.markers.set(d.id, m);
    }
    m.setLatLng([d.lat, d.lng]).setIcon(icon);
    m.setTooltipContent(`${esc(d.name)} · ${esc(vehLabel(d.vehicleType))} · ${esc(d.status)}`);
  }
  for (const [id, m] of S.markers) {
    if (!seen.has(id)) {
      S.driverLayer.removeLayer(m);
      S.markers.delete(id);
    }
  }
}

function pin(ll, cls, letter) {
  return L.marker(ll, { icon: L.divIcon({ className: '', iconSize: [26, 26], iconAnchor: [4, 26], html: `<div class="pin ${cls}"><span>${letter}</span></div>` }) });
}

function renderRideMarkers() {
  if (!S.map) return;
  S.rideLayer.clearLayers();
  const r = S.rides.get(S.sel);
  if (!r) return;
  const pts = [[r.pickupLat, r.pickupLng], [r.dropLat, r.dropLng]];
  pin(pts[0], 'pickup', 'P').addTo(S.rideLayer);
  pin(pts[1], 'drop', 'D').addTo(S.rideLayer);
  L.polyline(pts, { color: '#1c2431', weight: 2, dashArray: '4 6' }).addTo(S.rideLayer);
}

function focusRide(id) {
  S.sel = id;
  const r = S.rides.get(id);
  renderRideMarkers();
  renderQueue();
  if (r && S.map) {
    const pts = [[r.pickupLat, r.pickupLng], [r.dropLat, r.dropLng]];
    const d = S.drivers.find((x) => x.id === r.driverId);
    if (d?.lat != null) pts.push([d.lat, d.lng]);
    S.map.fitBounds(pts, { padding: [60, 60], maxZoom: 15 });
  }
}

function renderFormMarkers() {
  S.formLayer.clearLayers();
  if (F.pickup) pin([F.pickup.lat, F.pickup.lng], 'pickup', 'P').addTo(S.formLayer);
  if (F.drop) pin([F.drop.lat, F.drop.lng], 'drop', 'D').addTo(S.formLayer);
  const pts = [F.pickup, F.drop].filter(Boolean).map((p) => [p.lat, p.lng]);
  if (pts.length === 1) S.map.setView(pts[0], Math.max(S.map.getZoom(), 13));
  if (pts.length === 2) S.map.fitBounds(pts, { padding: [60, 60], maxZoom: 15 });
}

async function onMapClick(e) {
  if (!S.pick) return;
  const which = S.pick;
  setPick(null);
  const { lat, lng } = e.latlng;
  setPlace(which, { lat, lng, address: `${lat.toFixed(5)}, ${lng.toFixed(5)}` });
  try {
    const r = await call('GET', `/places/reverse?lat=${lat}&lng=${lng}`);
    if (F[which] && F[which].lat === lat) setPlace(which, { lat, lng, address: r.address.slice(0, 300) }, true);
  } catch {}
}

function setPick(which) {
  S.pick = which;
  $$('[data-pick]').forEach((b) => b.classList.toggle('armed', b.dataset.pick === which));
  const hint = $('#pickhint');
  hint.hidden = !which;
  if (which) hint.textContent = `Click the map to set the ${which === 'pickup' ? 'pickup' : 'drop'} point`;
}

/* ------------------------------------------------------------------ header */

function renderTop() {
  const rides = [...S.rides.values()];
  const waiting = rides.filter((r) => r.status === 'requested').length;
  const onTrip = rides.filter((r) => ACTIVE.includes(r.status)).length;
  const free = S.drivers.filter((d) => d.status === 'online').length;
  $('#c-wait b').textContent = waiting;
  $('#c-wait').classList.toggle('hot', waiting > 0);
  $('#c-trip b').textContent = onTrip;
  $('#c-free b').textContent = free;
  $('#c-today b').textContent = inr(S.dash.revenueToday || 0);
  $('#c-today span').textContent = `today · ${S.dash.completedToday || 0} trips`;
}

/* ------------------------------------------------------------------- queue */

function driverOptions(ride) {
  const from = { lat: ride.pickupLat, lng: ride.pickupLng };
  return S.drivers
    .filter((d) => d.approved && (d.status === 'online' || d.id === ride.driverId))
    .map((d) => ({ d, dist: d.lat != null ? km(d, from) : Infinity }))
    .sort((a, b) => a.dist - b.dist)
    .map(({ d, dist }) => {
      const away = Number.isFinite(dist) ? ` · ${dist.toFixed(1)} km away` : '';
      const type = d.vehicleType === ride.vehicleType ? '' : ` · ${vehLabel(d.vehicleType)}`;
      return `<option value="${d.id}">${esc(d.vehicleNumber)} · ${esc(d.name)}${type}${away}</option>`;
    })
    .join('');
}

function rideCard(r) {
  const cls = r.status === 'requested' ? (S.alerts.has(r.id) ? 'alert' : 'waiting') : r.status === 'scheduled' ? 'sched' : 'active';
  const when = r.status === 'scheduled' ? `Pickup ${fmtDT(r.scheduledAt)}` : ago(r.createdAt);
  const opts = driverOptions(r);
  const assignable = ['requested', 'scheduled', 'assigned', 'arrived'].includes(r.status);
  const driverLine = r.driverId
    ? `<div class="meta">${plate(r.vehicleNumber)} ${esc(r.driverName || '')} · ${esc(r.driverPhone || '')} · <span class="chip ${esc(r.status)}">${esc(r.status)}</span></div>
       <div class="meta otp-line">Trip OTP <span class="otp">${esc(r.startOtp)}</span></div>`
    : '';
  return `<article class="ride ${cls}${S.sel === r.id ? ' sel' : ''}" data-id="${r.id}">
    <div class="ride-top"><span class="id">#${r.id}</span><span class="tag">${r.source === 'phone' ? 'Phone' : 'App'}</span>
      <span class="tag">${esc(r.tripType)}${r.roundTrip ? ' · round trip' : ''}</span><span class="ago">${esc(when)}</span></div>
    <div><b>${esc(r.customerName || 'Customer')}</b> <span class="meta">${esc(r.customerPhone)}</span></div>
    <div class="route">${esc(r.pickupAddress)}<span class="arrow">→</span>${esc(r.dropAddress)}</div>
    <div class="meta">${esc(vehLabel(r.vehicleType))} · ${inr(r.fareEstimate)} · ${Number(r.distanceKm || 0)} km · ${esc(r.paymentMethod)}${r.notes ? ' · ' + esc(r.notes) : ''}</div>
    ${driverLine}
    <div class="actions">
      ${assignable ? `<select data-role="drv" aria-label="Driver for ride ${r.id}"><option value="">${r.driverId ? 'Change driver…' : 'Choose driver…'}</option>${opts}</select>
        <button class="btn small primary" data-act="assign">${r.driverId ? 'Reassign' : 'Assign'}</button>` : ''}
      <button class="btn small danger" data-act="cancel">Cancel</button>
    </div>
  </article>`;
}

function group(title, list, empty) {
  return `<section class="group"><h3>${title} <span class="n">${list.length}</span></h3>${
    list.length ? list.map(rideCard).join('') : `<div class="empty">${empty}</div>`
  }</section>`;
}

function renderQueue() {
  const q = $('#queue');
  if (!q) return;
  // Keep any half-made driver choice while the list refreshes.
  const chosen = {};
  $$('#queue select[data-role="drv"]').forEach((s) => {
    if (s.value) chosen[s.closest('.ride').dataset.id] = s.value;
  });
  const all = [...S.rides.values()];
  const waiting = all.filter((r) => r.status === 'requested').sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  const active = all.filter((r) => ACTIVE.includes(r.status)).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const sched = all.filter((r) => r.status === 'scheduled').sort((a, b) => new Date(a.scheduledAt) - new Date(b.scheduledAt));
  q.innerHTML =
    group('Needs a driver', waiting, 'Nobody is waiting.') +
    group('On the road', active, 'No rides in progress.') +
    (sched.length ? group('Scheduled', sched, '') : '');
  for (const [id, v] of Object.entries(chosen)) {
    const sel = $(`#queue .ride[data-id="${id}"] select[data-role="drv"]`);
    if (sel) sel.value = v;
  }
}

$('#queue').addEventListener('click', async (e) => {
  const card = e.target.closest('.ride');
  if (!card) return;
  const id = Number(card.dataset.id);
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) {
    if (e.target.closest('select')) return;
    return focusRide(id);
  }
  try {
    if (act === 'assign') {
      const v = $('select[data-role="drv"]', card).value;
      if (!v) return toast('Choose a driver first', true);
      await call('POST', `/admin/rides/${id}/assign`, { driverId: Number(v) });
      toast(`Ride #${id} assigned`);
    } else if (act === 'cancel') {
      if (!confirm(`Cancel ride #${id}?`)) return;
      await call('POST', `/admin/rides/${id}/cancel`, { reason: 'Cancelled by dispatcher' });
      toast(`Ride #${id} cancelled`);
    }
  } catch (err) {
    toast(err.message, true);
  }
});

/* ---------------------------------------------------------- booking form */

function setPlace(which, p, quiet) {
  F[which] = { lat: p.lat, lng: p.lng, address: (p.address || '').slice(0, 300) };
  $('#bk-' + which).value = F[which].address;
  $('#sg-' + which).hidden = true;
  if (!quiet) renderFormMarkers();
  updateEstimate();
}

function bindPlaceInput(which) {
  const input = $('#bk-' + which);
  const list = $('#sg-' + which);
  let t;
  input.addEventListener('input', () => {
    F[which] = null;
    clearTimeout(t);
    const q = input.value.trim();
    if (q.length < 3) return (list.hidden = true);
    t = setTimeout(async () => {
      try {
        const res = await call('GET', '/places/search?q=' + encodeURIComponent(q));
        list._res = res;
        list.innerHTML = res.length
          ? res.map((p, i) => `<li data-i="${i}">${esc(p.name)}<small>${esc(p.address)}</small></li>`).join('')
          : '<li class="muted">No matches. Try the Map button.</li>';
        list.hidden = false;
      } catch (e) {
        toast(e.message, true);
      }
    }, 350);
  });
  input.addEventListener('blur', () => setTimeout(() => (list.hidden = true), 200));
  list.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li[data-i]');
    if (!li) return;
    const p = list._res[li.dataset.i];
    const address = p.address.toLowerCase().includes(p.name.toLowerCase()) ? p.address : `${p.name}, ${p.address}`;
    setPlace(which, { lat: p.lat, lng: p.lng, address });
  });
}
bindPlaceInput('pickup');
bindPlaceInput('drop');

$$('[data-pick]').forEach((b) => b.addEventListener('click', () => setPick(S.pick === b.dataset.pick ? null : b.dataset.pick)));

$$('#bk-trip button').forEach((b) =>
  b.addEventListener('click', () => {
    F.trip = b.dataset.v;
    $$('#bk-trip button').forEach((x) => {
      x.classList.toggle('on', x === b);
      x.setAttribute('aria-checked', x === b);
    });
    $('#bk-out').hidden = F.trip !== 'outstation';
    updateEstimate();
  })
);
['#bk-round', '#bk-days', '#bk-when', '#bk-veh'].forEach((s) =>
  $(s).addEventListener('change', () => (s === '#bk-veh' ? renderEstimate() : updateEstimate()))
);
$('#bk-veh').addEventListener('change', renderDriverSelect);

function formTrip() {
  const out = F.trip === 'outstation';
  const when = $('#bk-when').value;
  return {
    pickup: F.pickup,
    drop: F.drop,
    tripType: F.trip,
    roundTrip: out && $('#bk-round').checked,
    days: out ? Math.max(1, Math.min(15, Number($('#bk-days').value) || 1)) : 1,
    ...(when ? { scheduledAt: new Date(when).toISOString() } : {}),
  };
}

let estTimer;
function updateEstimate() {
  clearTimeout(estTimer);
  estTimer = setTimeout(doEstimate, 250);
}

async function doEstimate() {
  const box = $('#bk-est');
  if (!F.pickup || !F.drop) {
    S.est = null;
    box.className = 'estimate muted';
    box.textContent = 'Set pickup and drop to see the fare.';
    return;
  }
  try {
    S.est = await call('POST', '/admin/estimate', formTrip());
    renderEstimate();
  } catch (e) {
    S.est = null;
    box.className = 'estimate err';
    box.textContent = e.message;
  }
}

function renderEstimate() {
  const box = $('#bk-est');
  if (!S.est) return;
  const v = $('#bk-veh').value;
  const cur = S.est.options.find((o) => o.vehicleType === v);
  box.className = 'estimate';
  box.innerHTML = `<b class="big">${cur ? inr(cur.fare) : '–'}</b>
    <span class="muted"> · ${S.est.distanceKm} km · about ${S.est.durationMin} min${S.est.routeSource === 'estimate' ? ' (straight-line estimate)' : ''}</span>
    <div class="fares">${S.est.options.map((o) => `<span class="${o.vehicleType === v ? 'sel' : 'muted'}">${esc(o.label)} ${inr(o.fare)}</span>`).join('')}</div>`;
}

function renderDriverSelect() {
  const sel = $('#bk-driver');
  const keep = sel.value;
  const v = $('#bk-veh').value;
  const online = S.drivers.filter((d) => d.approved && d.status === 'online');
  sel.innerHTML =
    `<option value="auto">Nearest free driver (automatic)</option><option value="hold">I will assign later</option>` +
    online
      .sort((a, b) => (b.vehicleType === v) - (a.vehicleType === v))
      .map((d) => `<option value="${d.id}">${esc(d.vehicleNumber)} · ${esc(d.name)}${d.vehicleType === v ? '' : ' · ' + esc(vehLabel(d.vehicleType))}</option>`)
      .join('');
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
}

$('#bk-phone').addEventListener('change', async () => {
  const p = $('#bk-phone').value.replace(/\D/g, '').slice(-10);
  if (p.length !== 10) return;
  try {
    const list = await call('GET', '/admin/customers?q=' + p);
    const c = list.find((x) => x.phone === p);
    if (c) {
      if (!$('#bk-name').value) $('#bk-name').value = c.name || '';
      toast(`Returning customer · ${c.trips} trips`);
    }
  } catch {}
});

$('#bk').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!F.pickup || !F.drop) return toast('Choose pickup and drop from the suggestions or with the Map button', true);
  const drv = $('#bk-driver').value;
  const body = {
    ...formTrip(),
    vehicleType: $('#bk-veh').value,
    customerPhone: $('#bk-phone').value,
    customerName: $('#bk-name').value.trim() || undefined,
    paymentMethod: $('#bk-pay').value,
    notes: $('#bk-notes').value.trim() || undefined,
    autoDispatch: drv === 'auto',
    ...(/^\d+$/.test(drv) ? { driverId: Number(drv) } : {}),
  };
  try {
    const r = await call('POST', '/admin/rides', body);
    toast(`Ride #${r.id} booked. Trip OTP ${r.startOtp}`);
    e.target.reset();
    F.pickup = F.drop = null;
    S.formLayer.clearLayers();
    $('#bk-out').hidden = true;
    $$('#bk-trip button').forEach((x, i) => {
      x.classList.toggle('on', i === 0);
      x.setAttribute('aria-checked', i === 0);
    });
    F.trip = 'local';
    doEstimate();
    focusRide(r.id);
  } catch (err) {
    toast(err.message, true);
    loadLiveRides();
  }
});

/* -------------------------------------------------------------------- tabs */

const TABS = ['desk', 'rides', 'customers', 'vehicles', 'drivers', 'fares', 'reports', 'dispatchers'];
function showTab(name) {
  const tabBtn = $('#tabs button[data-tab="' + name + '"]');
  if (!tabBtn || tabBtn.hidden) return; // not part of this role
  TABS.forEach((t) => ($('#tab-' + t).hidden = t !== name));
  $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  if (name === 'desk') setTimeout(() => S.map.invalidateSize(), 30);
  if (name === 'rides') loadRides();
  if (name === 'customers') loadCustomers();
  if (name === 'vehicles') renderVehiclesTable();
  if (name === 'drivers') renderDriversTable();
  if (name === 'fares') renderFares();
  if (name === 'reports') loadReport();
  if (name === 'dispatchers') loadDispatchers();
}
$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (b) showTab(b.dataset.tab);
});

/* ------------------------------------------------------------- rides tab */

async function loadRides() {
  const qs = new URLSearchParams();
  if ($('#rf-status').value) qs.set('status', $('#rf-status').value);
  if ($('#rf-from').value) qs.set('from', $('#rf-from').value);
  if ($('#rf-to').value) qs.set('to', $('#rf-to').value);
  if ($('#rf-q').value.trim()) qs.set('q', $('#rf-q').value.trim());
  try {
    const list = await call('GET', '/admin/rides?' + qs);
    $('#rides-table').innerHTML = `<thead><tr><th>Ride</th><th>Booked</th><th>Customer</th><th>Trip</th><th>Vehicle</th><th>Driver</th><th class="num">Fare</th><th>Status</th><th></th></tr></thead><tbody>${
      list.length
        ? list
            .map(
              (r) => `<tr data-id="${r.id}">
        <td><b>#${r.id}</b><div class="sub">${r.source === 'phone' ? 'Phone' : 'App'}</div></td>
        <td>${esc(fmtDT(r.createdAt))}</td>
        <td>${esc(r.customerName || '')}<div class="sub">${esc(r.customerPhone)}</div></td>
        <td>${esc(r.pickupAddress)}<div class="sub">to ${esc(r.dropAddress)} · ${Number(r.distanceKm || 0)} km · ${esc(r.tripType)}</div></td>
        <td>${esc(vehLabel(r.vehicleType))}</td>
        <td>${r.driverId ? `${plate(r.vehicleNumber)}<div class="sub">${esc(r.driverName)}</div>` : '<span class="muted">–</span>'}</td>
        <td class="num">${inr(r.fareFinal ?? r.fareEstimate)}<div class="sub">${esc(r.paymentMethod)} · ${esc(r.paymentStatus)}</div></td>
        <td><span class="chip ${esc(r.status)}">${esc(r.status)}</span>${r.cancelReason ? `<div class="sub">${esc(r.cancelReason)}</div>` : ''}${r.rating ? `<div class="sub">${'★'.repeat(r.rating)}</div>` : ''}</td>
        <td>${
          r.status === 'completed'
            ? `${r.paymentStatus === 'pending' ? '<button class="btn small" data-act="paid">Mark paid</button> ' : ''}<button class="btn small" data-act="fare">Edit fare</button>`
            : ['cancelled'].includes(r.status)
              ? ''
              : '<button class="btn small danger" data-act="cancel">Cancel</button>'
        }</td></tr>`
            )
            .join('')
        : '<tr><td colspan="9" class="muted">No rides match these filters.</td></tr>'
    }</tbody>`;
  } catch (e) {
    toast(e.message, true);
  }
}
$('#rf-go').addEventListener('click', loadRides);
$('#rides-table').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const id = Number(btn.closest('tr').dataset.id);
  try {
    if (btn.dataset.act === 'paid') await call('PATCH', `/admin/rides/${id}`, { paymentStatus: 'paid' });
    if (btn.dataset.act === 'fare') {
      const v = prompt(`Final fare for ride #${id} (₹)`);
      if (v === null) return;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) return toast('Enter a number', true);
      await call('PATCH', `/admin/rides/${id}`, { fareFinal: n });
    }
    if (btn.dataset.act === 'cancel') {
      if (!confirm(`Cancel ride #${id}?`)) return;
      await call('POST', `/admin/rides/${id}/cancel`, { reason: 'Cancelled by dispatcher' });
    }
    loadRides();
  } catch (err) {
    toast(err.message, true);
  }
});

/* --------------------------------------------------------- vehicles tab */

async function loadVehicles() {
  S.vehicles = await call('GET', '/admin/vehicles');
  if (!$('#tab-vehicles').hidden) renderVehiclesTable();
  const editing = S.drivers.find((x) => x.id === Number($('#dv-id').value));
  renderVehicleChoices(editing?.vehicleId);
}

function renderVehicleDocs(v) {
  const box = $('#vh-docs');
  box.hidden = !v;
  if (!v) return;
  $('#vh-docs-table').innerHTML = VEHICLE_DOCS.map(([kind, label]) => {
    const has = v.documents.includes(kind);
    return `<tr data-kind="${kind}"><td>${label}</td>
      <td>${has ? '<span class="chip online">Uploaded</span>' : '<span class="bad">Missing</span>'}</td>
      <td>${has ? '<button type="button" class="btn small" data-doc="view">View</button>' : ''}
        <label class="btn small">${has ? 'Replace' : 'Upload'}<input type="file" accept="image/jpeg,image/png,application/pdf" data-doc="upload" hidden></label></td></tr>`;
  }).join('');
}

$('#vh-docs-table').addEventListener('click', async (e) => {
  if (e.target.dataset.doc !== 'view') return;
  const kind = e.target.closest('tr').dataset.kind;
  try {
    const res = await fetch(`/api/admin/vehicles/${$('#vh-id').value}/documents/${kind}`, { headers: { Authorization: 'Bearer ' + S.token } });
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `Error ${res.status}`);
    window.open(URL.createObjectURL(await res.blob()), '_blank');
  } catch (err) {
    toast(err.message, true);
  }
});

$('#vh-docs-table').addEventListener('change', async (e) => {
  if (e.target.dataset.doc !== 'upload' || !e.target.files[0]) return;
  const file = e.target.files[0];
  const kind = e.target.closest('tr').dataset.kind;
  const id = Number($('#vh-id').value);
  try {
    if (file.size > 3 * 1024 * 1024) throw new Error('File is too large (3 MB maximum)');
    const res = await fetch(`/api/admin/vehicles/${id}/documents/${kind}`, {
      method: 'PUT',
      headers: { 'Content-Type': file.type, Authorization: 'Bearer ' + S.token },
      body: file,
    });
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `Error ${res.status}`);
    toast('Document saved');
    await loadVehicles();
    await loadDrivers();
    renderVehicleDocs(S.vehicles.find((x) => x.id === id));
  } catch (err) {
    toast(err.message, true);
    e.target.value = '';
  }
});

function renderVehiclesTable() {
  $('#vehicles-table').innerHTML = `<thead><tr><th>Vehicle</th><th>Driver</th><th>Status</th><th>RC</th><th>Insurance</th><th>Docs</th><th></th></tr></thead><tbody>${
    S.vehicles.length
      ? S.vehicles
          .map(
            (v) => `<tr data-id="${v.id}">
      <td>${plate(v.vehicleNumber)}<div class="sub">${esc(vehLabel(v.vehicleType))}${v.vehicleModel ? ' · ' + esc(v.vehicleModel) : ''} · ${v.seats} seats</div></td>
      <td>${v.driverId ? `${esc(v.driverName)}<div class="sub">${esc(v.driverPhone)}</div>` : '<span class="muted">Not allocated</span>'}</td>
      <td>${!v.active ? '<span class="bad">Retired</span>' : v.driverId ? '<span class="chip online">In use</span>' : '<span class="chip">Free</span>'}</td>
      <td>${expiry(v.rcExpiry)}</td><td>${expiry(v.insuranceExpiry)}</td>
      <td class="${v.documents.length < VEHICLE_DOCS.length ? 'warn' : ''}">${v.documents.length}/${VEHICLE_DOCS.length}</td>
      <td><button class="btn small" data-act="edit">Edit</button>${
        v.driverId ? '' : ` <button class="btn small ${v.active ? 'danger' : ''}" data-act="toggle">${v.active ? 'Retire' : 'Reactivate'}</button>`
      }</td></tr>`
          )
          .join('')
      : '<tr><td colspan="7" class="muted">No vehicles yet. Add the company\'s vehicles above, then give them to drivers.</td></tr>'
  }</tbody>`;
}

function fillVehicleForm(v) {
  $('#vh-id').value = v?.id || '';
  $('#vh-type').value = v?.vehicleType || S.fares[0]?.vehicleType || '';
  $('#vh-number').value = v?.vehicleNumber || '';
  $('#vh-model').value = v?.vehicleModel || '';
  $('#vh-seats').value = v?.seats || '';
  $('#vh-rc-exp').value = v?.rcExpiry || '';
  $('#vh-ins-exp').value = v?.insuranceExpiry || '';
  $('#veh-title').textContent = v ? `Edit ${v.vehicleNumber}` : 'Add a vehicle';
  renderVehicleDocs(v);
}
$('#vh-reset').addEventListener('click', () => fillVehicleForm(null));

$('#veh-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('#vh-id').value;
  const val = (sel) => $(sel).value.trim() || undefined;
  const body = {
    vehicleType: $('#vh-type').value,
    vehicleNumber: $('#vh-number').value.trim(),
    vehicleModel: val('#vh-model'),
    seats: $('#vh-seats').value ? Number($('#vh-seats').value) : undefined,
    rcExpiry: $('#vh-rc-exp').value || (id ? null : undefined),
    insuranceExpiry: $('#vh-ins-exp').value || (id ? null : undefined),
  };
  try {
    let added;
    if (id) await call('PATCH', `/admin/vehicles/${id}`, body);
    else added = await call('POST', '/admin/vehicles', body);
    await loadVehicles();
    await loadDrivers();
    if (added) {
      toast('Vehicle added. Upload the RC and insurance, then give it to a driver.');
      fillVehicleForm(S.vehicles.find((x) => x.id === added.id));
    } else {
      toast('Vehicle updated');
      fillVehicleForm(null);
    }
  } catch (err) {
    toast(err.message, true);
  }
});

$('#vehicles-table').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const v = S.vehicles.find((x) => x.id === Number(btn.closest('tr').dataset.id));
  if (btn.dataset.act === 'edit') {
    fillVehicleForm(v);
    $('#veh-details').open = true;
    $('#veh-details').scrollIntoView({ behavior: 'smooth' });
  }
  if (btn.dataset.act === 'toggle') {
    try {
      await call('PATCH', `/admin/vehicles/${v.id}`, { active: !v.active });
      await loadVehicles();
    } catch (err) {
      toast(err.message, true);
    }
  }
});

/* ----------------------------------------------------------- drivers tab */

function expiry(d) {
  if (!d) return '<span class="muted">–</span>';
  const days = Math.floor((new Date(d + 'T23:59:59') - Date.now()) / 86400000);
  const cls = days < 0 ? 'bad' : days <= 30 ? 'warn' : '';
  return `<span class="${cls}">${esc(d)}${days < 0 ? ' (expired)' : days <= 30 ? ` (${days} d)` : ''}</span>`;
}

const DOCS = [['photo', 'Driver photo'], ['licence', 'Driving licence']];
const VEHICLE_DOCS = [['rc', 'RC book'], ['insurance', 'Insurance']];
const ALL_DOCS = 4; // two on the driver, two on the vehicle
// Matches the server's default DRIVER_CANCEL_LIMIT_PER_DAY; only used here to colour the count, the server enforces the real limit.
const CANCEL_LIMIT = 3;

function renderDocs(d) {
  const box = $('#dv-docs');
  box.hidden = !d;
  if (!d) return;
  $('#dv-docs-table').innerHTML = DOCS.map(([kind, label]) => {
    const has = d.documents.includes(kind);
    return `<tr data-kind="${kind}"><td>${label}</td>
      <td>${has ? '<span class="chip online">Uploaded</span>' : '<span class="bad">Missing</span>'}</td>
      <td>${has ? '<button type="button" class="btn small" data-doc="view">View</button>' : ''}
        <label class="btn small">${has ? 'Replace' : 'Upload'}<input type="file" accept="image/jpeg,image/png,application/pdf" data-doc="upload" hidden></label></td></tr>`;
  }).join('');
}

$('#dv-docs-table').addEventListener('click', async (e) => {
  if (e.target.dataset.doc !== 'view') return;
  const kind = e.target.closest('tr').dataset.kind;
  try {
    const res = await fetch(`/api/admin/drivers/${$('#dv-id').value}/documents/${kind}`, { headers: { Authorization: 'Bearer ' + S.token } });
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `Error ${res.status}`);
    window.open(URL.createObjectURL(await res.blob()), '_blank');
  } catch (err) {
    toast(err.message, true);
  }
});

$('#dv-docs-table').addEventListener('change', async (e) => {
  if (e.target.dataset.doc !== 'upload' || !e.target.files[0]) return;
  const file = e.target.files[0];
  const kind = e.target.closest('tr').dataset.kind;
  const id = Number($('#dv-id').value);
  try {
    if (file.size > 3 * 1024 * 1024) throw new Error('File is too large (3 MB maximum)');
    const res = await fetch(`/api/admin/drivers/${id}/documents/${kind}`, {
      method: 'PUT',
      headers: { 'Content-Type': file.type, Authorization: 'Bearer ' + S.token },
      body: file,
    });
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `Error ${res.status}`);
    toast('Document saved');
    await loadDrivers();
    renderDocs(S.drivers.find((x) => x.id === id));
  } catch (err) {
    toast(err.message, true);
    e.target.value = '';
  }
});

function renderDriversTable() {
  $('#drivers-table').innerHTML = `<thead><tr><th>Vehicle</th><th>Driver</th><th>Status</th><th>Rating</th><th class="num">Trips today</th><th class="num">Cancels today</th><th>Licence</th><th>RC</th><th>Insurance</th><th>Docs</th><th></th></tr></thead><tbody>${
    S.drivers.length
      ? S.drivers
          .map(
            (d) => `<tr data-id="${d.id}">
      <td>${plate(d.vehicleNumber)}<div class="sub">${esc(vehLabel(d.vehicleType))}${d.vehicleModel ? ' · ' + esc(d.vehicleModel) : ''}</div></td>
      <td>${esc(d.name)}<div class="sub">${esc(d.phone)}</div></td>
      <td>${d.approved ? `<span class="chip ${esc(d.status)}">${esc(d.status)}</span>` : '<span class="bad">Pending approval</span>'}${d.lastSeen ? `<div class="sub">seen ${esc(ago(d.lastSeen))} ago</div>` : ''}</td>
      <td>${d.rating ? esc(d.rating) + ' ★' : '<span class="muted">–</span>'}</td>
      <td class="num">${d.tripsToday}</td>
      <td class="num ${d.cancelsToday >= CANCEL_LIMIT ? 'bad' : d.cancelsToday >= CANCEL_LIMIT - 1 ? 'warn' : ''}">${d.cancelsToday}</td>
      <td>${expiry(d.licenceExpiry)}<div class="sub">${esc(d.licenceNo || '')}</div></td>
      <td>${expiry(d.rcExpiry)}</td><td>${expiry(d.insuranceExpiry)}</td>
      <td class="${d.documents.length < ALL_DOCS ? 'warn' : ''}">${d.documents.length}/${ALL_DOCS}</td>
      <td><button class="btn small" data-act="edit">Edit</button> <button class="btn small ${d.approved ? 'danger' : ''}" data-act="approve">${d.approved ? 'Suspend' : 'Approve'}</button></td></tr>`
          )
          .join('')
      : '<tr><td colspan="11" class="muted">No drivers yet. Add your first driver above.</td></tr>'
  }</tbody>`;
}

// Free active vehicles, plus the one this driver already has.
function renderVehicleChoices(current) {
  const keep = $('#dv-vehicle').value;
  const opts = S.vehicles.filter((v) => (v.active && !v.driverId) || v.id === current);
  $('#dv-vehicle').innerHTML = opts.length
    ? opts.map((v) => `<option value="${v.id}">${esc(v.vehicleNumber)} · ${esc(vehLabel(v.vehicleType))}${v.vehicleModel ? ' · ' + esc(v.vehicleModel) : ''}</option>`).join('')
    : '<option value="">No free vehicle: add one on the Vehicles tab</option>';
  if (current) $('#dv-vehicle').value = String(current);
  else if (keep && opts.some((v) => String(v.id) === keep)) $('#dv-vehicle').value = keep;
}

function fillDriverForm(d) {
  $('#dv-id').value = d?.id || '';
  $('#dv-name').value = d?.name || '';
  $('#dv-phone').value = d?.phone || '';
  $('#dv-phone').disabled = !!d;
  renderVehicleChoices(d?.vehicleId);
  $('#dv-lic').value = d?.licenceNo || '';
  $('#dv-lic-exp').value = d?.licenceExpiry || '';
  $('#drv-title').textContent = d ? `Edit ${d.name}` : 'Add a driver';
  renderDocs(d);
}
$('#dv-reset').addEventListener('click', () => fillDriverForm(null));

$('#drv-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('#dv-id').value;
  const val = (s) => $(s).value.trim() || undefined;
  const body = {
    name: $('#dv-name').value.trim(),
    vehicleId: $('#dv-vehicle').value ? Number($('#dv-vehicle').value) : undefined,
    licenceNo: val('#dv-lic'),
    licenceExpiry: $('#dv-lic-exp').value || (id ? null : undefined),
  };
  try {
    let added;
    if (id) await call('PATCH', `/admin/drivers/${id}`, body);
    else added = await call('POST', '/admin/drivers', { ...body, phone: $('#dv-phone').value });
    await loadDrivers();
    if (added) {
      // Stay on the new driver so their documents can be uploaded straight away.
      toast('Driver added. Upload the documents, then press Approve.');
      fillDriverForm(S.drivers.find((x) => x.id === added.id));
    } else {
      toast('Driver updated');
      fillDriverForm(null);
    }
  } catch (err) {
    toast(err.message, true);
  }
});

$('#drivers-table').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const d = S.drivers.find((x) => x.id === Number(btn.closest('tr').dataset.id));
  if (btn.dataset.act === 'edit') {
    fillDriverForm(d);
    $('#drv-details').open = true;
    $('#drv-details').scrollIntoView({ behavior: 'smooth' });
  }
  if (btn.dataset.act === 'approve') {
    try {
      await call('PATCH', `/admin/drivers/${d.id}`, { approved: !d.approved });
      await loadDrivers();
    } catch (err) {
      toast(err.message, true);
    }
  }
});

/* ------------------------------------------------------------- fares tab */

// Local: base fare covers base km, extra distance is per km, the total floors at min fare, and a
// 10pm-5am trip costs the night surcharge more. Outstation: per km, with a minimum km billed per
// day and a flat driver allowance per day. See backend/src/services/fare.js for the exact formula.
const LOCAL_FIELDS = [
  ['baseFare', 'Base fare (₹)'],
  ['baseKm', 'Base fare covers (km)'],
  ['perKm', 'Per km beyond base (₹)'],
  ['minFare', 'Minimum fare (₹)'],
  ['nightPercent', 'Night surcharge, 10pm–5am (%)'],
];
const FARE_FIELDS = [['waitingPerMin', 'Waiting per minute (₹)']];
const OUTSTATION_FIELDS = [
  ['outstationPerKm', 'Outstation per km (₹)'],
  ['outstationMinKmDay', 'Minimum km billed per day'],
  ['driverAllowanceDay', 'Driver allowance per day (₹)'],
];
const ALL_FARE_FIELDS = [...LOCAL_FIELDS, ...FARE_FIELDS, ...OUTSTATION_FIELDS];

function fareCard(f, isNew) {
  const field = ([k, l]) => `<label>${l}<input name="${k}" type="number" min="0" step="0.5" value="${f[k] ?? 0}" required></label>`;
  return `<form class="card" data-type="${esc(f.vehicleType || '')}">
    <h2>${isNew ? 'Add a vehicle type' : esc(f.label)}</h2>
    <div class="fare-fields">
      ${isNew ? '<label>Short code<input name="vehicleType" placeholder="e.g. innova" pattern="[a-z0-9_-]{2,30}"></label>' : ''}
      <label>Name shown to customers<input name="label" value="${esc(f.label || '')}" required></label>
      <label>Seats<input name="seats" type="number" min="1" value="${f.seats ?? 4}" required></label>
      <h3>Local trips</h3>
      ${LOCAL_FIELDS.map(field).join('')}
      ${FARE_FIELDS.map(field).join('')}
      <h3>Outstation trips</h3>
      ${OUTSTATION_FIELDS.map(field).join('')}
      <input type="hidden" name="perMin" value="${f.perMin ?? 0}">
      <label class="check"><input name="active" type="checkbox" ${f.active !== false ? 'checked' : ''}> Available to book</label>
    </div>
    <div class="actions end"><button class="btn primary" type="submit">Save ${isNew ? 'vehicle' : 'rates'}</button></div>
  </form>`;
}

function renderFares() {
  $('#fares-grid').innerHTML = S.fares.map((f) => fareCard(f, false)).join('') + fareCard({}, true);
}

$('#fares-grid').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const fd = new FormData(form);
  const type = (form.dataset.type || String(fd.get('vehicleType') || '')).trim().toLowerCase();
  if (!type) return toast('Enter a short code for the new vehicle', true);
  const body = { label: fd.get('label'), seats: Number(fd.get('seats')), active: form.elements.active.checked };
  ALL_FARE_FIELDS.forEach(([k]) => (body[k] = Number(fd.get(k))));
  body.perMin = Number(fd.get('perMin')); // not part of the pricing model; kept so saving doesn't wipe it
  try {
    S.fares = await call('PUT', `/admin/fares/${encodeURIComponent(type)}`, body);
    toast('Fares saved');
    await loadFares();
    renderFares();
    doEstimate();
  } catch (err) {
    toast(err.message, true);
  }
});

/* ----------------------------------------------------------- reports tab */

async function loadReport() {
  const qs = new URLSearchParams();
  if ($('#rp-from').value) qs.set('from', $('#rp-from').value);
  if ($('#rp-to').value) qs.set('to', $('#rp-to').value);
  try {
    const r = await call('GET', '/admin/reports?' + qs);
    S.lastReport = r;
    const total = (rows, k) => rows.reduce((s, x) => s + x[k], 0);
    $('#rp-drivers').innerHTML = `<thead><tr><th>Driver</th><th>Vehicle</th><th class="num">Trips</th><th class="num">Fares</th><th class="num">Commission</th><th class="num">Cash collected</th></tr></thead><tbody>${
      r.drivers.length
        ? r.drivers.map((d) => `<tr><td>${esc(d.name)}</td><td>${plate(d.vehicleNumber)}</td><td class="num">${d.trips}</td><td class="num">${inr(d.revenue)}</td><td class="num">${inr(d.commission)}</td><td class="num">${inr(d.cashCollected)}</td></tr>`).join('') +
          `<tr><td><b>Total</b></td><td></td><td class="num"><b>${total(r.drivers, 'trips')}</b></td><td class="num"><b>${inr(total(r.drivers, 'revenue'))}</b></td><td class="num"><b>${inr(total(r.drivers, 'commission'))}</b></td><td class="num"><b>${inr(total(r.drivers, 'cashCollected'))}</b></td></tr>`
        : '<tr><td colspan="6" class="muted">No completed trips in this period.</td></tr>'
    }</tbody>`;
    $('#rp-daily').innerHTML = `<thead><tr><th>Date</th><th class="num">Trips</th><th class="num">Fares</th><th class="num">Commission</th></tr></thead><tbody>${
      r.daily.length
        ? r.daily.map((d) => `<tr><td>${esc(d.day)}</td><td class="num">${d.trips}</td><td class="num">${inr(d.revenue)}</td><td class="num">${inr(d.commission)}</td></tr>`).join('')
        : '<tr><td colspan="4" class="muted">No completed trips in this period.</td></tr>'
    }</tbody>`;
  } catch (e) {
    toast(e.message, true);
  }
}
$('#rp-go').addEventListener('click', loadReport);
$('#rp-csv').addEventListener('click', () => {
  if (!S.lastReport) return;
  const rows = [['Driver', 'Vehicle', 'Trips', 'Fares', 'Commission', 'Cash collected'], ...S.lastReport.drivers.map((d) => [d.name, d.vehicleNumber, d.trips, d.revenue, d.commission, d.cashCollected])];
  const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv' }));
  a.download = `driver-report-${today()}.csv`;
  a.click();
});

/* ------------------------------------------------------------------ customers */

async function loadCustomers() {
  try {
    S.customers = await call('GET', '/admin/customers?q=' + encodeURIComponent($('#cu-q').value.trim()));
    renderCustomers();
  } catch (e) {
    toast(e.message, true);
  }
}

function renderCustomers() {
  $('#cu-table').innerHTML = `<thead><tr><th>Name</th><th>Mobile</th><th>Trips</th><th>Cancelled today</th><th>Last ride</th><th>Status</th><th></th></tr></thead><tbody>${
    S.customers.length
      ? S.customers
          .map(
            (c) => `<tr data-id="${c.id}">
        <td><b>${esc(c.name || '(no name)')}</b></td><td>${esc(c.phone)}</td><td>${esc(c.trips)}</td>
        <td>${c.cancelsToday >= 3 ? `<b style="color:var(--alert,#C93B32)">${esc(c.cancelsToday)}</b>` : esc(c.cancelsToday)}</td>
        <td>${c.lastRide ? esc(new Date(c.lastRide).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })) : ''}</td>
        <td><span class="chip ${c.isActive ? 'completed' : 'cancelled'}">${c.isActive ? 'Active' : 'Switched off'}</span></td>
        <td><button class="btn small ${c.isActive ? 'danger' : ''}" data-act="toggle">${c.isActive ? 'Switch off' : 'Switch on'}</button></td></tr>`
          )
          .join('')
      : '<tr><td colspan="7" class="muted">No customers found.</td></tr>'
  }</tbody>`;
}

$('#cu-go').addEventListener('click', loadCustomers);
$('#cu-q').addEventListener('keydown', (e) => e.key === 'Enter' && loadCustomers());
$('#cu-table').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act="toggle"]');
  if (!btn) return;
  const c = S.customers.find((x) => x.id === Number(btn.closest('tr').dataset.id));
  if (!c) return;
  if (c.isActive && !confirm(`Switch off ${c.name || c.phone}? They will be signed out and cannot book until you switch them on again.`)) return;
  try {
    await call('PATCH', '/admin/customers/' + c.id, { isActive: !c.isActive });
    toast(c.isActive ? `${c.name || c.phone} is switched off` : `${c.name || c.phone} can book again`);
    loadCustomers();
  } catch (err) {
    toast(err.message, true);
  }
});

/* -------------------------------------------------------- dispatchers (admin) */

async function loadDispatchers() {
  try {
    S.dispatchers = await call('GET', '/admin/dispatchers');
    renderDispatchers();
  } catch (e) {
    toast(e.message, true);
  }
}

function renderDispatchers() {
  $('#dp-table').innerHTML = `<thead><tr><th>Name</th><th>Mobile</th><th>Status</th><th></th></tr></thead><tbody>${
    S.dispatchers.length
      ? S.dispatchers
          .map(
            (d) => `<tr data-id="${d.id}">
        <td><b>${esc(d.name)}</b></td><td>${esc(d.phone)}</td>
        <td><span class="chip ${d.isActive ? 'completed' : 'cancelled'}">${d.isActive ? 'Active' : 'Switched off'}</span></td>
        <td><button class="btn small" data-act="password">Set password</button>
          <button class="btn small ${d.isActive ? 'danger' : ''}" data-act="toggle">${d.isActive ? 'Switch off' : 'Switch on'}</button></td></tr>`
          )
          .join('')
      : '<tr><td colspan="4" class="muted">No dispatchers yet. Add one above.</td></tr>'
  }</tbody>`;
}

$('#dp-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await call('POST', '/admin/dispatchers', { name: $('#dp-name').value.trim(), phone: $('#dp-phone').value, password: $('#dp-pass').value });
    $('#dp-form').reset();
    toast('Dispatcher added');
    loadDispatchers();
  } catch (err) {
    toast(err.message, true);
  }
});

$('#dp-table').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const d = S.dispatchers.find((x) => x.id === Number(btn.closest('tr').dataset.id));
  if (!d) return;
  try {
    if (btn.dataset.act === 'toggle') {
      await call('PATCH', '/admin/dispatchers/' + d.id, { isActive: !d.isActive });
      toast(d.isActive ? `${d.name} can no longer sign in` : `${d.name} can sign in again`);
    } else {
      const password = prompt(`New password for ${d.name} (at least 8 characters)`);
      if (!password) return;
      await call('PATCH', '/admin/dispatchers/' + d.id, { password });
      toast('Password changed');
    }
    loadDispatchers();
  } catch (err) {
    toast(err.message, true);
  }
});

/* -------------------------------------------------------------------- boot */

$('#rp-from').value = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
$('#rp-to').value = today();

(async () => {
  if (!S.token) return;
  try {
    const me = await call('GET', '/me');
    if (!['admin', 'dispatcher'].includes(me.role)) throw new Error('not office staff');
    S.role = me.role;
    sessionStorage.setItem('role', me.role);
    await startApp();
  } catch {
    sessionStorage.removeItem('tk');
    sessionStorage.removeItem('role');
    S.token = null;
  }
})();
