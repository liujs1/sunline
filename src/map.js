import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { createBasemap } from './basemap.js';
import { destination, measure, sightLine } from './geo.js';
import { lunarDisc } from './celestial.js';
import { bodyName } from './planning.js';
import { eventLabels } from './timeline.js';
import { icon } from './icons.js';
import { skyOverlay } from './path-overlay.js';

const mobile = () => matchMedia('(max-width: 760px)').matches;
const orange = '#ff801d',
  blue = '#377df1';
const displayAngle = (a) => a.toFixed(1) + '°';
export const formatDistance = (km) => (Number.isInteger(km) ? km.toFixed(1) : String(km));

function solarGlyph() {
  const rays = Array.from(
    { length: 12 },
    (_, i) => `<path d="M28 2v5" transform="rotate(${30 * i} 28 28)"/>`,
  ).join('');
  return `<svg viewBox="0 0 56 56" width="56" height="56"><g stroke-linecap="round" stroke-width="3" stroke="#ff8b13">${rays}</g><circle cx="28" cy="28" r="16" fill="#ff9e15" stroke="white" stroke-width="3"/></svg>`;
}

function marker(map, type, point, title, zIndexOffset) {
  const art = type === 'sun' ? solarGlyph() : icon(type === 'camera' ? 'Camera' : 'Building2').outerHTML;
  const shape = L.divIcon({
    className: 'map-marker ' + type,
    html: `<div class="mark">${art}</div><span class="mark-label"></span>`,
    iconSize: [40, 40],
    iconAnchor: [20, type === 'building' ? 40 : 20],
  });
  const m = L.marker(point, {
    icon: shape,
    draggable: type !== 'sun',
    keyboard: type !== 'sun',
    interactive: type !== 'sun',
    title,
    zIndexOffset,
    autoPanOnFocus: false,
  }).addTo(map);
  m.setLabel = (text) => {
    m.getElement().querySelector('.mark-label').textContent = text;
  };
  return m;
}

function guide(map, color, dashed = false) {
  const style = {
    interactive: false,
    lineCap: 'round',
    lineJoin: 'round',
    smoothFactor: 0,
    dashArray: dashed ? '10 9' : null,
  };
  const halo = L.polyline([], { ...style, color: '#fff', weight: 6, opacity: 0.88 }).addTo(map);
  const line = L.polyline([], { ...style, color, weight: 3.5 }).addTo(map);
  return (point, angle, enabled, anchor, stroke = color) => {
    line.setStyle({ color: stroke });
    const path = enabled ? sightLine(point, angle, anchor) : [];
    halo.setLatLngs(path);
    line.setLatLngs(path);
  };
}

function drawAngle(angle, radius, sunriseAngle) {
  const mid = ((angle - 90) * Math.PI) / 180;
  const x = radius * Math.cos(mid),
    y = radius * Math.sin(mid);
  const arc = `M 0 0 V ${-radius} A ${radius} ${radius} 0 ${angle > 180 ? 1 : 0} 1 ${x} ${y} Z`;
  const textAngle = ((angle * 0.5 - 90) * Math.PI) / 180;
  return `<svg width="2" height="2" overflow="visible" aria-hidden="true">
    <path d="${arc}" fill="#ffaf2024"/>
    <path d="M0 0V${-radius - 14}" fill="none" stroke="#545e6d" stroke-dasharray="4 4" stroke-width="1.4"/>
    <path d="M0 ${-radius - 19}l-3.5 8 3.5-2 3.5 2Z" fill="#545e6d"/>
    <path d="M 0 ${-radius} A ${radius} ${radius} 0 ${angle > 180 ? 1 : 0} 1 ${x} ${y}" fill="none" stroke="#f9942d" stroke-width="1.65"/>
    <text y="${-radius - 23}" text-anchor="middle" class="north-text">N</text>
    <text x="${(radius + 22) * Math.cos(textAngle) + 5}" y="${(radius + 22) * Math.sin(textAngle) + 4}" text-anchor="middle" class="angle-text">${displayAngle(sunriseAngle)}</text></svg>`;
}

export function mountMap(state, controls) {
  const map = L.map('map', {
    zoomControl: false,
    attributionControl: false,
    minZoom: 4,
    maxZoom: 20,
    zoomSnap: 0.25,
    zoomDelta: 0.75,
    preferCanvas: false,
    boxZoom: false,
  }).setView(state.target, 13);
  const { setTerrain, reserve, setRegion: switchBase } = createBasemap(map, controls.notify, state.region);
  L.control.scale({ imperial: false, maxWidth: 110 }).addTo(map);
  const updateTracks = skyOverlay(map, state);
  const referenceLine = L.polyline([], {
    weight: 3.5,
    color: '#007b65',
    className: 'photo-extension',
    dashArray: '10 6',
    interactive: false,
  }).addTo(map);
  let searchPin;
  function removePin() {
    searchPin?.remove();
    searchPin = undefined;
  }
  function locate(point, actions) {
    removePin();
    center(point, point.kind === '区县' ? 12.5 : point.kind === '道路' ? 15 : 16.75);
    const pin = L.divIcon({
      className: 'place-pin',
      html: icon('MapPin').outerHTML,
      iconSize: [34, 34],
      iconAnchor: [17, 32],
    });
    searchPin = L.marker(point, { icon: pin, zIndexOffset: 2000 }).addTo(map);
    const body = document.createElement('div');
    body.className = 'location-pop';
    const title = document.createElement('b');
    title.textContent = point.name;
    const detail = document.createElement('small');
    detail.textContent = [
      point.district || state.region.name,
      point.kind,
      point.lat.toFixed(5) + ', ' + point.lng.toFixed(5),
    ]
      .filter(Boolean)
      .join(' · ');
    body.append(title, detail);
    for (const [label, choose] of Object.entries(actions)) {
      const b = document.createElement('button');
      b.textContent = label;
      b.onclick = () => {
        removePin();
        choose();
      };
      body.append(b);
    }
    searchPin.bindPopup(body, { offset: [0, -25], autoPan: false, closeOnClick: true }).openPopup();
    searchPin.once('popupclose', () => {
      searchPin?.remove();
      searchPin = undefined;
    });
  }
  const sunLine = guide(map, orange);
  const viewLine = guide(map, blue, true);
  const aim = L.polyline([], { interactive: false, weight: 2.7, color: '#1955af', opacity: 0.9 }).addTo(map);
  const sector = L.marker(state.target, {
    icon: L.divIcon({ className: 'angle', iconSize: [0, 0] }),
    zIndexOffset: -500,
    interactive: false,
    keyboard: false,
  }).addTo(map);
  const target = marker(map, 'building', state.target, '拖动以调整目标建筑', 1000);
  const camera = marker(map, 'camera', state.shot.camera, '自由拖动相机，靠近蓝线吸附', 500);
  const sun = marker(map, 'sun', state.target, '日出方向', 150);
  const panel = document.getElementById('planner');
  const timeline = document.getElementById('timeline');
  const main = document.querySelector('main');
  function frame() {
    const size = map.getSize();
    const phone = mobile();
    const scout = main.classList.contains('scouting');
    const card = document.getElementById('sc-card');
    const activePanel = scout ? document.getElementById('sc-panel') : phone && !card.hidden ? card : panel;
    const left = phone ? 0 : activePanel.getBoundingClientRect().right;
    const right =
      !phone && main.classList.contains('tilted')
        ? size.x - document.getElementById('map-dock').getBoundingClientRect().left
        : 0;
    // Keep the projection origin fixed when a candidate card replaces the
    // phone sheet. Only the map credits need to follow the card's height.
    const lower = phone ? activePanel.getBoundingClientRect().height : 0;
    const sheet = phone && !card.hidden ? card.getBoundingClientRect().height : lower;
    main.style.setProperty('--sheet-height', sheet + 'px');
    const bottom = lower + (scout ? 0 : timeline.getBoundingClientRect().height) + (phone ? 17 : 25);
    const top = phone ? 72 : scout ? 26 : 78;
    const height = Math.max(80, size.y - top - bottom);
    return {
      width: size.x - left - right,
      height,
      offset: L.point((left - right) / 2, (top - bottom) / 2 - (phone ? 10 : 4)),
    };
  }
  function center(point = state.target, zoom = map.getZoom()) {
    const { offset } = frame();
    const projected = map.project(point, zoom).subtract(offset);
    map.setView(map.unproject(projected, zoom), zoom, { animate: false });
  }
  function fit() {
    const { width, height } = frame();
    const { target, shot } = state;
    if (Number.isFinite(state.freeBearing)) {
      center(shot.camera);
      stamp();
      return;
    }
    const a = map.project(target, 13),
      b = map.project(shot.camera, 13);
    const desired = Math.max(40, Math.min(width * (mobile() ? 0.3 : 0.315), height * 0.41));
    const z = 13 + Math.log2(desired / Math.max(0.01, a.distanceTo(b)));
    const zoom = Math.min(18, Math.max(map.getMinZoom(), Math.floor(z * 4) / 4));
    // For distant sites, allow more space for the baseline by centring it
    // between camera and target, keeping both markers clear of the controls.
    const overview = map.getBoundsZoom(state.region.terrainBounds[0], true);
    if (zoom < overview && a.distanceTo(b) > 0) {
      const dx = Math.abs(b.x - a.x),
        dy = Math.abs(b.y - a.y);
      const maxScale = Math.min(
        (width * (mobile() ? 0.45 : 0.59)) / Math.max(1, dx),
        (height * 0.51) / Math.max(1, dy),
      );
      const pairZoom = Math.min(overview, Math.floor((13 + Math.log2(maxScale)) * 4) / 4);
      const z2 = Math.max(zoom, pairZoom);
      const mid = a.add(b.subtract(a).multiplyBy(mobile() ? 0.25 : 0.36));
      center(map.unproject(mid, 13), z2);
    } else center(target, zoom);
    stamp();
  }
  map.on('dragend', () => {
    if (!map.getBounds().intersects(L.latLngBounds(state.region.terrainBounds[0]))) fit();
  });
  timeline.querySelector('#chart-toggle').addEventListener('click', () => fit());
  function stamp() {
    const { width, height } = frame();
    const theta = (state.shot.targetAzimuth * Math.PI) / 180;
    const free = Number.isFinite(state.freeBearing);
    const point = free ? state.shot.camera : state.target;
    const origin = map.latLngToContainerPoint(point);
    const nearNorth = mobile() && Math.cos(theta) > 0.7;
    const sideLimit =
      (Math.sin(theta) > 0
        ? map.getSize().x - origin.x - (mobile() ? 62 : 75)
        : origin.x - (mobile() ? 45 : panel.getBoundingClientRect().right + 44)) /
      Math.max(0.01, Math.abs(Math.sin(theta)));
    const dist = Math.max(
      nearNorth ? 65 : 45,
      Math.min(
        sideLimit,
        width * 0.315,
        height * 0.46,
        (height * 0.5 - (mobile() ? 33 : 53)) / Math.max(0.05, Math.abs(Math.cos(theta))),
      ),
    );
    const { shot } = state;
    const metresPerPx = (40075016.686 * Math.cos((point.lat * Math.PI) / 180)) / (256 * 2 ** map.getZoom());
    sun.setLatLng(destination(point, shot.targetAzimuth, (dist * metresPerPx) / 1000));
    const label =
      state.event === 'manual' || shot.fallback
        ? bodyName(state.body)
        : eventLabels(state.body)[['rise', 'transit', 'set'].indexOf(state.event)];
    sun.setLabel(label + ' ' + shot.time);
    const element = sun.getElement();
    element.title = bodyName(state.body) + '方向';
    element.classList.toggle('label-above', Math.cos(theta) > 0.58);
    element.classList.toggle(
      'edge-label',
      mobile() && origin.x + Math.sin(theta) * dist > map.getSize().x - 85,
    );
    const art = element.querySelector('.mark');
    if (state.body === 'moon') art.innerHTML = lunarDisc(shot.instant);
    else if (element.dataset.kind !== state.body) {
      if (state.body === 'sun') art.innerHTML = solarGlyph();
      else art.replaceChildren(icon(state.body === 'milkyway' ? 'Orbit' : 'Sparkles'));
    }
    element.dataset.kind = state.body;
    const radius = Math.min(mobile() ? 48 : 88, dist * 0.38);
    sector.setLatLng(point);
    sector.getElement().innerHTML = drawAngle(shot.targetAzimuth, radius, shot.azimuth);
    sector.getElement().hidden = sun.getElement().hidden = !state.forward;
    sector.getElement().classList.toggle('north-conflict', nearNorth && dist < 110);
    const gap = map.project(point).distanceTo(map.project(shot.camera));
    camera.getElement().classList.toggle('compact', !free && gap < (mobile() ? 68 : 108));
    const cc = map.latLngToContainerPoint(shot.camera);
    const targetPixel = map.latLngToContainerPoint(point);
    camera.getElement().classList.toggle('label-above', cc.y < targetPixel.y - 22 && cc.y > 100);
    camera.getElement().classList.toggle('edge-label', mobile() && cc.x > map.getSize().x - 87);
    updateTracks();
    reserve([
      [point, 0, -4, 35, 43],
      [shot.camera, 0, 16, 35, 51],
      ...(state.forward
        ? [
            [sun.getLatLng(), 0, 16, 37, 50],
            [point, radius * 0.55, -radius * 0.52, radius * 0.65, radius * 0.72],
          ]
        : []),
    ]);
  }
  function update() {
    const { shot, distance } = state;
    const free = Number.isFinite(state.freeBearing);
    const point = free ? shot.camera : state.target;
    sunLine(
      point,
      shot.targetAzimuth,
      state.forward,
      null,
      state.body === 'sun' ? orange : state.body === 'moon' ? '#596acc' : '#9053cf',
    );
    viewLine(point, shot.reverse, state.backward, state.camera ? null : { km: distance, point: shot.camera });
    aim.setLatLngs(!free && state.camera ? [shot.camera, point] : []);
    if (state.reference) {
      const site = state.reference.camera;
      const baseline = measure(point, site);
      const path = sightLine(point, baseline.bearing, { km: baseline.distance, point: site }).reverse();
      path.push(...sightLine(point, (baseline.bearing + 180) % 360).slice(1));
      referenceLine.setLatLngs(path);
    } else referenceLine.setLatLngs([]);
    camera.getElement().classList.toggle('free', !!state.camera);
    target.getElement().hidden = free;
    if (!free) {
      target.setLatLng(point);
      target.setLabel(point.name);
    }
    camera.setLatLng(shot.camera);
    camera.setLabel(free ? '机位' : '机位 · ' + formatDistance(distance) + ' km');
    stamp();
  }
  map.on('zoomend', stamp);
  let held = false;
  function candidate(point, bypass, project = (p) => map.project(p)) {
    if (Number.isFinite(state.freeBearing)) return { point, gap: Infinity, photo: false };
    const { distance, bearing } = measure(state.target, point);
    const pixel = project(point);
    const gapTo = (site) => {
      const p = project(site);
      return Math.hypot(pixel.x - p.x, pixel.y - p.y);
    };
    const onReverseSide = Math.cos(((bearing - state.shot.reverse) * Math.PI) / 180) > 0;
    const gap = onReverseSide ? gapTo(destination(state.target, state.shot.reverse, distance)) : Infinity;
    if (!state.reference || !state.snap || bypass) return { point, gap, photo: false };
    const baseline = measure(state.target, state.reference.camera);
    const reverseHalf = Math.cos(((bearing - baseline.bearing) * Math.PI) / 180) < 0;
    const along = destination(state.target, baseline.bearing + (reverseHalf ? 180 : 0), distance);
    const photoGap = gapTo(along);
    if (photoGap <= 12 && (!state.backward || photoGap < gap))
      return { point: along, gap: Infinity, photo: true };
    return { point, gap, photo: false };
  }
  function dragCamera(location, wasSnapped, bypass, project) {
    const { point, gap, photo } = candidate(location, bypass, project);
    const snapped = controls.placeCamera(point, gap, wasSnapped, bypass, false);
    return { snapped, magnetic: snapped || photo };
  }
  map.on('click', ({ latlng, originalEvent }) => {
    if (state.picking === 'target') return controls.target(latlng, true);
    const freePlacement = state.picking === 'camera' && originalEvent.altKey;
    if (!freePlacement && controls.pick?.(latlng, map.latLngToContainerPoint(latlng))) return;
    const { point, gap, photo } = candidate(latlng, originalEvent.altKey);
    if (
      Number.isFinite(state.freeBearing) ||
      state.picking === 'camera' ||
      (state.backward && gap <= 12) ||
      photo
    )
      controls.placeCamera(point, gap, false, originalEvent.altKey, true);
  });
  target.on('dragend', () => controls.target(target.getLatLng(), false));
  camera.on('dragstart', () => {
    held = !state.camera;
  });
  camera.on('drag', (e) => {
    const result = dragCamera(camera.getLatLng(), held, e.originalEvent?.altKey);
    held = result.snapped;
    camera.getElement().classList.toggle('magnetic', result.magnetic);
  });
  camera.on('dragend', () => {
    camera.getElement().classList.remove('magnetic');
    update();
  });
  window.addEventListener('resize', () => {
    map.invalidateSize({ pan: false });
    if (!controls.resize?.()) fit();
    stamp();
  });
  update();
  fit();
  function zoom(n) {
    const point = map.containerPointToLatLng(map.getSize().divideBy(2).add(frame().offset));
    center(point, Math.max(map.getMinZoom(), Math.min(20, map.getZoom() + n)));
  }
  return {
    map,
    frame,
    center,
    dragCamera,
    update,
    locate,
    removePin,
    getCenter: () => map.containerPointToLatLng(map.getSize().divideBy(2).add(frame().offset)),
    fit,
    setTerrain,
    setRegion(region) {
      removePin();
      switchBase(region);
    },
    zoom,
    overview: () => {
      const area = frame(),
        size = map.getSize();
      const zoom = map.getBoundsZoom(
        state.region.bounds,
        false,
        L.point(size.x - area.width + 25, size.y - area.height + 25),
      );
      center(L.latLngBounds(state.region.bounds).getCenter(), zoom);
    },
  };
}
