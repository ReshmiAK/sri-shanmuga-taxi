import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { LEAFLET_CSS, LEAFLET_JS } from './leafletAssets';

// OpenStreetMap through Leaflet inside a WebView. Needs no Google key and works the same in Expo Go,
// emulators and release builds. Markers are plain data: { id, lat, lng, kind, label }.
// kind: pickup | drop | driver | car | me

const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
@@LEAFLET_CSS@@
<style>
html,body,#m{margin:0;height:100%;background:#eef0f3}
.leaflet-control-attribution{font-size:9px}
.dot{width:20px;height:20px;border-radius:50%;border:4px solid #1c2431;box-sizing:border-box}
.pickup{background:#f6c90e}.drop{background:#1c2431;border-color:#fff}
.me{background:#2f6fed;border:3px solid #fff;box-shadow:0 0 0 2px rgba(47,111,237,.35)}
.car{font-size:26px;line-height:26px;text-align:center;filter:drop-shadow(0 1px 2px rgba(0,0,0,.5))}
.driver{font-size:32px;line-height:32px;text-align:center;filter:drop-shadow(0 1px 3px rgba(0,0,0,.6))}
.tip{background:#1c2431;color:#fff;border:0;font-weight:700}
</style></head><body><div id="m"></div>
@@LEAFLET_JS@@
<script>
var post=function(o){window.ReactNativeWebView.postMessage(JSON.stringify(o))};
var map=L.map('m',{zoomControl:false,attributionControl:true}).setView([12.1277,78.1579],15);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(map);
var marks={},quiet=false,pad=0;
function vc(){var s=map.getSize();return map.containerPointToLatLng([s.x/2,(s.y-pad)/2])}
function icon(k){
  if(k==='car')return L.divIcon({className:'',html:'<div class="car">🚕</div>',iconSize:[28,28],iconAnchor:[14,14]});
  if(k==='driver')return L.divIcon({className:'',html:'<div class="driver">🚕</div>',iconSize:[34,34],iconAnchor:[17,17]});
  return L.divIcon({className:'',html:'<div class="dot '+k+'"></div>',iconSize:[20,20],iconAnchor:[10,10]});
}
// Slide a vehicle to its new position instead of jumping, and turn the car to face the way it is going.
// The taxi emoji faces left, so it is mirrored when the move is towards the east.
function glide(mk,lat,lng){
  var from=mk.getLatLng();
  if(Math.abs(from.lat-lat)<1e-7&&Math.abs(from.lng-lng)<1e-7)return;
  if(Math.abs(lng-from.lng)>1e-6){
    var el=mk.getElement&&mk.getElement();
    if(el&&el.firstChild)el.firstChild.style.transform=lng>from.lng?'scaleX(-1)':'none';
  }
  if(mk._raf)cancelAnimationFrame(mk._raf);
  var t0=null,dur=1000;
  function step(ts){
    if(t0===null)t0=ts;
    var k=Math.min(1,(ts-t0)/dur);
    mk.setLatLng([from.lat+(lat-from.lat)*k,from.lng+(lng-from.lng)*k]);
    if(k<1)mk._raf=requestAnimationFrame(step);else mk._raf=0;
  }
  mk._raf=requestAnimationFrame(step);
}
window.setMarkers=function(list){
  var seen={};
  list.forEach(function(m){
    seen[m.id]=1;
    var cur=marks[m.id];
    if(cur){
      if(cur._k!==m.kind){cur.setIcon(icon(m.kind));cur._k=m.kind}
      if(m.kind==='driver'||m.kind==='car')glide(cur,m.lat,m.lng);else cur.setLatLng([m.lat,m.lng]);
    }else{
      var mk=L.marker([m.lat,m.lng],{icon:icon(m.kind),interactive:!!m.label});
      mk._k=m.kind;mk.addTo(map);marks[m.id]=mk;
    }
    if(m.label){marks[m.id].bindTooltip(m.label,{permanent:m.kind==='car',direction:'top',className:'tip',offset:[0,-14]})}
  });
  Object.keys(marks).forEach(function(id){if(!seen[id]){map.removeLayer(marks[id]);delete marks[id]}});
};
var casing=null,line=null;
window.setRoute=function(pts){
  if(casing){map.removeLayer(casing);map.removeLayer(line);casing=line=null}
  if(!pts||pts.length<2)return;
  casing=L.polyline(pts,{color:'#fff',weight:9,opacity:.9,lineCap:'round',lineJoin:'round',interactive:false}).addTo(map);
  line=L.polyline(pts,{color:'#2f6fed',weight:5,opacity:1,lineCap:'round',lineJoin:'round',interactive:false}).addTo(map);
};
window.setPad=function(p){pad=p||0;var c=vc();post({t:'move',lat:c.lat,lng:c.lng})};
window.flyTo=function(lat,lng,z){quiet=true;z=z||16;var p=map.project([lat,lng],z);p.y+=pad/2;map.setView(map.unproject(p,z),z,{animate:true});setTimeout(function(){quiet=false},700)};
window.fit=function(pts,pad){
  if(!pts.length)return;quiet=true;
  map.fitBounds(L.latLngBounds(pts.map(function(p){return[p.lat,p.lng]})),{paddingTopLeft:[40,pad.top],paddingBottomRight:[40,pad.bottom],maxZoom:16,animate:true});
  setTimeout(function(){quiet=false},700);
};
map.on('moveend',function(){var c=vc();post({t:'move',lat:c.lat,lng:c.lng})});
post({t:'ready'});var c0=vc();post({t:'move',lat:c0.lat,lng:c0.lng});
</script></body></html>`;
// Leaflet is part of the page itself, so the map does not wait for a download before it can start.
const HTML = PAGE.replace('@@LEAFLET_CSS@@', () => `<style>${LEAFLET_CSS}</style>`).replace('@@LEAFLET_JS@@', () => `<script>${LEAFLET_JS}</script>`);

export const LiveMap = forwardRef(function LiveMap({ markers = [], route, onMove, style, bottomPad = 0 }, ref) {
  const web = useRef(null);
  const ready = useRef(false);
  const latest = useRef(markers);
  latest.current = markers;

  const pending = useRef([]);
  const run = useCallback((js) => {
    if (ready.current) web.current?.injectJavaScript(js + ';true;');
    else pending.current.push(js);
  }, []);
  const push = useCallback(() => run(`window.setMarkers(${JSON.stringify(latest.current)})`), [run]);

  useImperativeHandle(
    ref,
    () => ({
      flyTo: (lat, lng, z) => run(`window.flyTo(${lat},${lng},${z || 16})`),
      fit: (pts, pad) => run(`window.fit(${JSON.stringify(pts)},${JSON.stringify(pad || { top: 80, bottom: 300 })})`),
    }),
    [run]
  );

  const key = useMemo(() => JSON.stringify(markers), [markers]);
  useEffect(() => {
    push();
  }, [key, push]);

  // How much of the bottom of the map is covered by the sheet: the pickup pin sits in the middle of what is left.
  useEffect(() => {
    run(`window.setPad(${Math.round(bottomPad)})`);
  }, [bottomPad, run]);

  // `route` is an array of [lat, lng]; null or empty clears the line.
  const routeKey = route ? route.length + ':' + route[0]?.join() + ':' + route[route.length - 1]?.join() : '';
  useEffect(() => {
    run(`window.setRoute(${JSON.stringify(route || null)})`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, run]);

  return (
    <View style={[StyleSheet.absoluteFill, style]}>
      <WebView
        ref={web}
        originWhitelist={['*']}
        source={{ html: HTML, baseUrl: 'https://localhost' }}
        style={{ flex: 1, backgroundColor: '#eef0f3' }}
        javaScriptEnabled
        domStorageEnabled
        onMessage={(e) => {
          try {
            const m = JSON.parse(e.nativeEvent.data);
            if (m.t === 'ready') {
              ready.current = true;
              pending.current.splice(0).forEach((js) => web.current?.injectJavaScript(js + ';true;'));
            } else if (m.t === 'move') onMove?.({ latitude: m.lat, longitude: m.lng });
          } catch {}
        }}
      />
    </View>
  );
});
