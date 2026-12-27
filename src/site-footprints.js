import L from 'leaflet';
import { footprint, loadBuildings } from './buildings.js';
import { loadStreets } from './streets.js';
import { bridgeTargets } from './extra-targets.js';
import { destination } from './geo.js';

const minZoom = 16.25;
const styles = {
  roof: { color: '#3677bf', fill: '0b', edge: '69', width: 0.85 },
  bridge: { color: '#c77224', fill: '20', edge: 'ad', width: 1.05 },
  footbridge: { color: '#0c927f', fill: '35', edge: 'd1', width: 1.25 },
};

// Offset both sides of a mapped centre line by the deck's half width.
// Cap the miter length so hairpin ramps cannot produce long spikes.
function deckOutline(points, half) {
  const normals = [];
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    const length = Math.hypot(dx, dy) || 1;
    normals.push({ x: -dy / length, y: dx / length });
  }
  const left = [], right = [];
  for (let i = 0; i < points.length; i++) {
    const a = normals[i - 1] || normals[0];
    const b = normals[i] || a;
    const factor = half / Math.max(0.5, 1 + a.x * b.x + a.y * b.y);
    const dx = (a.x + b.x) * factor, dy = (a.y + b.y) * factor;
    left.push({ x: points[i].x + dx, y: points[i].y + dy });
    right.push({ x: points[i].x - dx, y: points[i].y - dy });
  }
  return left.concat(right.reverse());
}

function feature(points, kind, object, size) {
  const path = new Path2D();
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const { x, y } of points) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    path.lineTo(x, y);
  }
  if (right < 0 || bottom < 0 || left > size.x || top > size.y) return;
  path.closePath();
  return { path, left, right, top, bottom, kind, object };
}

function pickedPoint(item, latlng, region) {
  const { object, kind } = item;
  const { lat, lng } = latlng;
  if (kind === 'roof') {
    const [x, y] = object.row;
    return {
      id: [region.id, kind, x.toString(36), y.toString(36), object.radius.toString(36)].join(':'),
      kind, lat, lng, center: { lat: object.lat, lng: object.lng },
      name: object.name || '未命名楼宇', named: !!object.name,
      height: object.height, heightSource: object.source,
    };
  }
  const preset = bridgeTargets[region.id]?.find((point) => point.streetId === object.id);
  const name = preset?.name || object.name;
  const fallback = object.footbridge ? '未命名人行天桥' : object.kind === 'rail' ? '高架轨道' : '未命名桥梁';
  return {
    id: [region.id, kind, object.id, Math.round(lng * 1e6), Math.round(lat * 1e6)].join(':'),
    kind, lat, lng, name: name || fallback, named: !!name,
    height: object.height, heightSource: object.heightSource, streetId: object.id,
    bridge: true, footbridge: object.footbridge, roadKind: object.kind,
    width: object.width, layer: object.layer,
  };
}

export function createFootprints(map) {
  // Leaflet gives canvases in tilePane z-index 100. This stays above the
  // basemap but inside tilePane, below the separate overlayPane for paths.
  const canvas = L.DomUtil.create('canvas', 'leaflet-zoom-animated site-footprints', map.getPane('tilePane'));
  Object.assign(canvas.style, {
    position: 'absolute', left: '0', top: '0', pointerEvents: 'none', zIndex: '125', transformOrigin: '0 0',
  });
  canvas.hidden = true;
  const ctx = canvas.getContext('2d');
  const pools = new Map();
  let region, sheet, scheduled, revision = 0, destroyed = false;
  let kinds = new Set();

  function active() {
    return !destroyed && region && kinds.size && map.getZoom() >= minZoom;
  }

  // Retain a padded data window across short pans. The shared building loader
  // already covers a 3.25 km radius when the camera and subject coincide.
  function nearby(type, center, required) {
    const cached = pools.get(type);
    if (cached && center.distanceTo(cached.center) + required <= cached.radius) return cached.promise;
    let radius = required * 1.2 + 200;
    let job;
    if (type === 'roof') {
      radius = Math.max(3250, radius);
      const edge = destination(center, 0, radius / 1000 - 3.25);
      job = loadBuildings(center, edge, region);
    } else {
      job = loadStreets(center, region, radius).then((roads) => roads.filter((road) => road.bridge));
    }
    const promise = job.catch((error) => {
      if (pools.get(type)?.promise === promise) pools.delete(type);
      throw error;
    });
    pools.set(type, { center, radius, promise });
    return promise;
  }

  async function redraw(id) {
    const zoom = map.getZoom(), center = map.getCenter();
    const padding = map.getSize().multiplyBy(0.1).round();
    const size = map.getSize().add(padding.multiplyBy(2));
    const origin = map.getPixelBounds().min.subtract(padding);
    const metres = 40075016.686 * Math.cos(center.lat * Math.PI / 180) / (256 * 2 ** zoom);
    const radius = Math.hypot(size.x, size.y) * metres * 0.51;
    const [roofs, roads] = await Promise.allSettled([
      kinds.has('roof') ? nearby('roof', center, radius) : [],
      kinds.has('bridge') || kinds.has('footbridge') ? nearby('decks', center, radius) : [],
    ]);
    if (id !== revision || !active() || zoom !== map.getZoom()) return;
    const items = [];
    const project = ([lng, lat]) => map.project([lat, lng], zoom).subtract(origin);
    if (roofs.status === 'fulfilled') {
      const scaleX = Math.cos(center.lat * Math.PI / 180) * 111320;
      for (const building of roofs.value) {
        if (building.kind === 'wall' || building.kind === 'roof') continue;
        if (Math.abs(building.lng - center.lng) * scaleX > size.x * metres / 2 + building.radius ||
            Math.abs(building.lat - center.lat) * 111100 > size.y * metres / 2 + building.radius) continue;
        const item = feature(footprint(building).map(project), 'roof', building, size);
        if (item) items.push(item);
      }
    }
    if (roads.status === 'fulfilled') {
      for (const road of roads.value) {
        const kind = road.footbridge ? 'footbridge' : 'bridge';
        if (!kinds.has(kind)) continue;
        const outline = deckOutline(road.path.map(project), Math.max(1, road.width / (2 * metres)));
        const item = feature(outline, kind, road, size);
        if (item) items.push(item);
      }
    }
    // Paint lower surfaces first and hit-test in reverse order at crossings.
    items.sort((a, b) => Number(a.kind !== 'roof') - Number(b.kind !== 'roof') ||
      a.object.height - b.object.height || Number(a.kind === 'footbridge') - Number(b.kind === 'footbridge'));
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(size.x * ratio);
    canvas.height = Math.round(size.y * ratio);
    canvas.style.width = size.x + 'px';
    canvas.style.height = size.y + 'px';
    ctx.scale(ratio, ratio);
    ctx.lineJoin = 'round';
    for (const item of items) {
      const style = styles[item.kind];
      ctx.fillStyle = style.color + style.fill;
      ctx.strokeStyle = style.color + style.edge;
      ctx.lineWidth = style.width;
      ctx.fill(item.path);
      ctx.stroke(item.path);
    }
    ctx.resetTransform();
    const anchor = map.unproject(origin, zoom);
    L.DomUtil.setPosition(canvas, map.latLngToLayerPoint(anchor));
    sheet = { items, origin, zoom, anchor };
    canvas.hidden = !items.length;
  }

  function queue() {
    const id = ++revision;
    cancelAnimationFrame(scheduled);
    if (!active()) {
      canvas.hidden = true;
      sheet = null;
      return;
    }
    scheduled = requestAnimationFrame(() => redraw(id));
  }
  function zooming({ center, zoom }) {
    if (!sheet) return;
    const position = map._latLngToNewLayerPoint(sheet.anchor, zoom, center);
    L.DomUtil.setTransform(canvas, position, map.getZoomScale(zoom, sheet.zoom));
  }
  function update(nextRegion, nextKinds, hidden) {
    if (destroyed) return;
    const enabled = new Set(hidden ? [] : nextKinds.filter((kind) => Object.hasOwn(styles, kind)));
    if (region?.id === nextRegion.id && enabled.size === kinds.size && [...enabled].every((k) => kinds.has(k))) return;
    if (region?.id !== nextRegion.id) pools.clear();
    region = nextRegion;
    kinds = enabled;
    sheet = null;
    canvas.hidden = true;
    queue();
  }
  function pick(latlng) {
    if (!sheet || !active() || canvas.hidden || sheet.zoom !== map.getZoom()) return null;
    const { x, y } = map.project(latlng, sheet.zoom).subtract(sheet.origin);
    for (let i = sheet.items.length - 1; i >= 0; i--) {
      const item = sheet.items[i];
      if (x < item.left || x > item.right || y < item.top || y > item.bottom) continue;
      if (ctx.isPointInPath(item.path, x, y)) return pickedPoint(item, latlng, region);
    }
    return null;
  }
  function destroy() {
    destroyed = true;
    map.off('moveend resize', queue);
    map.off('zoomanim', zooming);
    cancelAnimationFrame(scheduled);
    pools.clear();
    sheet = null;
    canvas.remove();
  }
  map.on('moveend resize', queue);
  map.on('zoomanim', zooming);
  return { update, pick, destroy };
}
