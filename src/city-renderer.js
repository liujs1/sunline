import { createCanopy, groundFrame, loadCity, loadOverview } from './city-data.js';
import { drawCity, pickCity } from './city-drawing.js';
import { loadElevation } from './elevation.js';

const rad = Math.PI / 180;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const limitZoom = (zoom) => clamp(zoom, 4, 22);
const wrap = (degrees) => ((degrees % 360) + 360) % 360;

// Orthographic camera. Bearing is the compass heading at the top of the
// screen. A positive pitch foreshortens north and raises objects on screen.
function projection(view, frame, width, height, elevation) {
  const { center, bearing, pitch, zoom, offsetX, offsetY, heightColors } = view;
  const originX = width / 2 + offsetX, originY = height / 2 + offsetY;
  const terrain = view.terrain && elevation;
  const seaLevel = terrain ? (terrain(center.lat, center.lng) ?? 0) : 0;
  const relief = Math.min(2.2, Math.max(1, 2 ** ((12 - zoom) / 2)));
  const ground = (point) => terrain ? ((terrain(point.lat, point.lng) ?? seaLevel) - seaLevel) * relief : 0;
  const scale = 256 * 2 ** zoom / (40075016.686 * Math.cos(center.lat * rad));
  const [cx, cz] = frame.xy(center.lng, center.lat);
  const cos = Math.cos(bearing * rad), sin = Math.sin(bearing * rad);
  const tilt = Math.cos(pitch * rad), rise = Math.sin(pitch * rad) * scale;
  const a = scale * cos, b = -scale * tilt * sin;
  const c = -scale * sin, d = -scale * tilt * cos;
  const left = originX - a * cx - c * cz;
  const top = originY - b * cx - d * cz;
  function project(x, z, elevation = 0) {
    return [a * x + c * z + left, b * x + d * z + top - elevation * rise];
  }
  function flatPoint(x, y, elevation = 0) {
    const right = (x - originX) / scale;
    const forward = (originY - y - elevation * rise) / (tilt * scale);
    return frame.location(cx + right * cos + forward * sin, cz - right * sin + forward * cos);
  }
  function unproject(x, y, elevation = 0) {
    let point = flatPoint(x, y, elevation);
    if (!terrain || !rise) return point;
    // Along this ray only screen Y varies with terrain height. Reuse DEM
    // samples directly on gentle slopes, but bracket the intersection so
    // steep slopes cannot oscillate between opposite sides of the cursor.
    let low = Math.min(0, (terrain.minimum - seaLevel) * relief);
    let high = Math.max(0, (terrain.maximum - seaLevel) * relief);
    let offset = 0, closest = point, error = Infinity;
    for (let i = 0; i < 32; i++) {
      const level = ground(point);
      const residual = Math.abs(level - offset) * rise;
      if (residual < 0.01) return point;
      if (residual < error) {
        closest = point;
        error = residual;
      }
      if (level > offset) low = offset;
      else high = offset;
      offset = i < 6 && level > low && level < high ? level : (low + high) / 2;
      point = flatPoint(x, y, elevation + offset);
    }
    // A DEM coverage boundary can have a discontinuity and no exact root.
    return closest;
  }
  function transform(ctx, elevation = 0) {
    ctx.transform(a, b, c, d, left, top - elevation * rise);
  }
  // Boost only the skyline at district and city scales, never the underlying
  // heights returned by picking or used by the camera mounting controls.
  const boost = clamp(2 ** ((14.5 - zoom) * 0.55), 1, 10);
  return {
    width, height, scale, tilt, rise, project, unproject, transform, frame, zoom, boost,
    terrain, ground, flatPoint, seaLevel, relief, heightColors, originX, originY, center,
  };
}

// Coverage controls data loading and the empty-view hint, never the camera.
function outsideCoverage(lens, region) {
  const [[south, west], [north, east]] = (lens.terrain && region.terrainBounds?.[0]) || region.bounds;
  const { width, height, flatPoint } = lens;
  const corners = [flatPoint(0, 0), flatPoint(width, 0), flatPoint(0, height), flatPoint(width, height)];
  return corners.every((p) => p.lat < south) || corners.every((p) => p.lat > north) ||
    corners.every((p) => p.lng < west) || corners.every((p) => p.lng > east);
}

export function createCityRenderer(canvas, { region, center, onPick, onChange, onDraw, onError }) {
  const ctx = canvas.getContext('2d', { alpha: false });
  const events = new AbortController();
  const canopy = createCanopy(region, requestFrame, onError);
  const pointers = new Map();
  const oldCursor = canvas.style.cursor;
  const oldTouchAction = canvas.style.touchAction;
  const oldPointerEvents = canvas.style.pointerEvents;
  const view = {
    center: { lat: center.lat, lng: center.lng }, zoom: 16.4, bearing: 338, pitch: 48,
    terrain: false, heightColors: false, offsetX: 0, offsetY: 0,
  };
  let city, pending, drawn, gesture;
  let elevation, demRequest;
  let markers = {};
  let animation, settle, reload;
  let destroyed = false;
  let inputEnabled = true;
  let moving = false;
  let dataQueued = false;
  canvas.style.touchAction = 'none';
  canvas.style.cursor = 'grab';

  function getView() {
    return { ...view, center: { ...view.center } };
  }

  function camera() {
    return projection(view, city?.frame ?? groundFrame(view.center), canvas.clientWidth, canvas.clientHeight, elevation);
  }

  function screenPoint(point, height = 0) {
    const lens = camera();
    const aboveGround = height * (point.bridge ? 1 : lens.boost);
    const [x, y] = lens.project(...lens.frame.xy(point.lng, point.lat), lens.ground(point) + aboveGround);
    return { x, y };
  }

  function geoPoint(x, y) {
    return camera().unproject(x, y);
  }

  function requestFrame() {
    if (animation || destroyed) return;
    animation = requestAnimationFrame(() => {
      animation = 0;
      const lens = camera();
      const { width, height } = lens;
      if (!width || !height) return;
      // Reproject the previous neighbourhood cheaply while the new
      // geometry loads. Finishing the request schedules a full redraw.
      const quick = moving || Boolean(pending && city);
      const pixelLimit = quick ? 1000000 : 3600000;
      const ratio = Math.min(window.devicePixelRatio || 1, quick ? 1 : 2, Math.sqrt(pixelLimit / (width * height)));
      const w = Math.round(width * ratio), h = Math.round(height * ratio);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
      const outside = outsideCoverage(lens, region);
      drawn = drawCity(ctx, lens, outside ? null : city, markers, quick, canopy.trees);
      if (outside) {
        ctx.fillStyle = '#526374';
        ctx.font = '14px "PingFang SC", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('已超出' + region.name + '地图数据范围', lens.originX, lens.originY - 12);
        const action = view.terrain ? '点居中按钮返回' : '点「目标建筑」返回';
        ctx.fillText('缩小地图或' + action, lens.originX, lens.originY + 12);
      }
      onDraw?.({ view: getView() });
    });
  }

  function refreshData() {
    if (destroyed) return;
    const lens = camera();
    if (!lens.width || !lens.height) return;
    if (outsideCoverage(lens, region)) {
      pending = null;
      canopy.clear();
      return;
    }
    const extent = Math.hypot(lens.width / 2 + Math.abs(view.offsetX),
      (lens.height / 2 + Math.abs(view.offsetY)) / lens.tilt) / lens.scale;
    // Tall façades can enter the near side before their base is visible.
    const needed = extent + Math.max(250, 480 * lens.rise / (lens.scale * lens.tilt));
    const wide = view.zoom < 14.9 || needed > 5100;
    if (!wide && view.zoom >= 16) canopy.update(view.center, extent);
    else canopy.clear();
    function covers(data) {
      if (!data) return false;
      if (wide || data.overview) return !!data.overview === wide;
      const [x, z] = data.frame.xy(view.center.lng, view.center.lat);
      return Math.hypot(x, z) + needed < data.radius;
    }
    if (covers(city)) {
      pending = null;
      return;
    }
    if (covers(pending)) return;
    const anchor = view.center;
    const radius = Math.max(1400, needed * 1.22 + 420);
    const request = { frame: groundFrame(anchor), radius, overview: wide };
    pending = request;
    const scene = wide ? loadOverview(region) : loadCity(region, anchor, radius);
    scene.then((loaded) => {
      if (destroyed || pending !== request) return;
      pending = null;
      city = loaded;
      requestFrame();
    }).catch((error) => {
      if (destroyed || pending !== request) return;
      pending = null;
      requestFrame();
      onError?.(error);
    });
  }

  function update(interactive) {
    clearTimeout(settle);
    moving = interactive;
    requestFrame();
    if (moving) {
      // Throttle instead of waiting for a pause: a long continuous drag
      // should keep loading coverage as the camera moves between districts.
      reload ??= setTimeout(() => {
        reload = null;
        refreshData();
      }, 100);
      settle = setTimeout(() => {
        moving = false;
        requestFrame();
      }, 145);
    } else {
      clearTimeout(reload);
      reload = null;
      // Changing city and fitting a photo can set the camera several times
      // in one task. Only load the final extent and level of detail.
      if (!dataQueued) {
        dataQueued = true;
        queueMicrotask(() => {
          dataQueued = false;
          refreshData();
        });
      }
    }
    onChange?.(getView());
  }

  function setView(changes, interactive = false) {
    if (destroyed) return;
    const point = changes.center;
    if (point && Number.isFinite(point.lat) && Number.isFinite(point.lng)) {
      view.center = {
        lat: clamp(point.lat, -85.05112878, 85.05112878),
        lng: clamp(point.lng, -180, 180),
      };
    }
    if (Number.isFinite(changes.zoom)) view.zoom = limitZoom(changes.zoom);
    if (Number.isFinite(changes.bearing)) view.bearing = wrap(changes.bearing);
    if (Number.isFinite(changes.pitch)) view.pitch = clamp(changes.pitch, 0, 75);
    for (const key of ['offsetX', 'offsetY']) {
      if (Number.isFinite(changes[key])) view[key] = changes[key];
    }
    if (typeof changes.terrain === 'boolean') view.terrain = changes.terrain;
    if (typeof changes.heightColors === 'boolean') view.heightColors = changes.heightColors;
    if (view.terrain && !elevation && !demRequest) {
      demRequest = loadElevation(region).then((loaded) => {
        if (destroyed) return;
        elevation = loaded;
        refreshData();
        requestFrame();
      }).catch((error) => {
        demRequest = null;
        if (view.terrain && !destroyed) onError?.(error);
      });
    }
    update(interactive);
  }

  function point(event) {
    const box = canvas.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  // Keep the geographic point under the cursor or the pinch midpoint fixed.
  function anchored(anchor, x, y, changes) {
    const next = { ...view, ...changes };
    next.zoom = limitZoom(next.zoom);
    const frame = city?.frame ?? groundFrame(view.center);
    const lens = projection(next, frame, canvas.clientWidth, canvas.clientHeight, elevation);
    const at = lens.unproject(x, y);
    changes.center = {
      lat: view.center.lat + anchor.lat - at.lat,
      lng: view.center.lng + anchor.lng - at.lng,
    };
    setView(changes, true);
  }

  function pinch() {
    const [first, second] = pointers.values();
    const dx = second.x - first.x, dy = second.y - first.y;
    return {
      x: (first.x + second.x) / 2, y: (first.y + second.y) / 2,
      distance: Math.max(1, Math.hypot(dx, dy)), angle: Math.atan2(dy, dx),
    };
  }

  function start(event) {
    if (!inputEnabled || (event.button !== 0 && event.button !== 2)) return;
    canvas.setPointerCapture(event.pointerId);
    const p = point(event);
    pointers.set(event.pointerId, p);
    const rotate = event.shiftKey || event.button === 2;
    const start = pointers.size > 1 ? pinch() : p;
    gesture = { start, rotate, view: getView(), anchor: camera().unproject(start.x, start.y), moved: pointers.size > 1 };
    canvas.style.cursor = rotate ? 'move' : 'grabbing';
  }

  function drag(event) {
    if (!gesture || !pointers.has(event.pointerId)) return;
    const p = point(event);
    pointers.set(event.pointerId, p);
    const { start, rotate, view: initial, anchor } = gesture;
    if (pointers.size >= 2) {
      const current = pinch();
      anchored(anchor, current.x, current.y, {
        zoom: initial.zoom + Math.log2(current.distance / start.distance),
        bearing: initial.bearing - (current.angle - start.angle) / rad,
      });
      return;
    }
    const dx = p.x - start.x, dy = p.y - start.y;
    if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
    gesture.moved = true;
    if (rotate) setView({ bearing: initial.bearing - dx * 0.35, pitch: initial.pitch + dy * 0.25 }, true);
    else anchored(anchor, p.x, p.y, {});
  }

  function end(event) {
    if (!pointers.delete(event.pointerId) || !gesture) return;
    if (pointers.size) {
      const start = pointers.size >= 2 ? pinch() : pointers.values().next().value;
      gesture = { start, moved: true, view: getView(), anchor: camera().unproject(start.x, start.y) };
      return;
    }
    const tap = !gesture.moved && !gesture.rotate && event.type === 'pointerup';
    gesture = null;
    canvas.style.cursor = 'grab';
    if (tap && drawn) {
      const { x, y } = point(event);
      onPick?.(pickCity(drawn, x, y));
    } else if (moving) update(false);
  }

  function listen(name, handler) {
    canvas.addEventListener(name, handler, { signal: events.signal, passive: false });
  }
  function clearPointers() {
    gesture = null;
    for (const id of pointers.keys()) {
      if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    }
    pointers.clear();
  }
  function enableInteractions(enabled) {
    if (destroyed) return;
    inputEnabled = enabled;
    if (!enabled) clearPointers();
    canvas.style.cursor = enabled ? 'grab' : oldCursor;
    canvas.style.touchAction = enabled ? 'none' : oldTouchAction;
    canvas.style.pointerEvents = enabled ? oldPointerEvents : 'none';
  }
  listen('pointerdown', start);
  listen('pointermove', drag);
  listen('pointerup', end);
  listen('pointercancel', end);
  listen('lostpointercapture', end);
  listen('contextmenu', (event) => { if (inputEnabled) event.preventDefault(); });
  listen('wheel', (event) => {
    if (!inputEnabled) return;
    event.preventDefault();
    const { x, y } = point(event);
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : 1);
    anchored(camera().unproject(x, y), x, y, { zoom: view.zoom - clamp(delta, -200, 200) / 320 });
  });
  const observer = new ResizeObserver(() => {
    requestFrame();
    refreshData();
  });
  observer.observe(canvas);
  // Let the host supply its initial extent before starting any network work.
  queueMicrotask(() => {
    if (!destroyed && !dataQueued && !pending && !city) setView({});
  });
  return {
    getView, setView, screenPoint, geoPoint, enableInteractions,
    setMarkers(next) {
      markers = { ...markers, ...next };
      requestFrame();
    },
    destroy() {
      destroyed = true;
      events.abort();
      clearPointers();
      observer.disconnect();
      cancelAnimationFrame(animation);
      clearTimeout(reload);
      clearTimeout(settle);
      canopy.clear();
      canvas.style.cursor = oldCursor;
      canvas.style.touchAction = oldTouchAction;
      canvas.style.pointerEvents = oldPointerEvents;
      city = pending = drawn = null;
    },
  };
}
