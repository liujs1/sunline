import { icon } from './icons.js';

export const types = {
  footbridge: { name: '人行天桥', short: '天桥', color: '#078574', icon: 'Footprints' },
  bridge: { name: '立交与高架', short: '高架', color: '#bf6619', icon: 'Waypoints' },
  roof: { name: '楼顶', short: '楼顶', color: '#336dbe', icon: 'Building2' },
  mountain: { name: '山地', short: '山地', color: '#638234', icon: 'Mountain' },
};
const glyphs = new Map();
function symbol(type) {
  if (!glyphs.has(type)) {
    const image = new Image();
    const svg = icon(types[type].icon);
    svg.setAttribute('stroke', 'white');
    svg.setAttribute('stroke-width', '2.5');
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.outerHTML);
    glyphs.set(type, image);
  }
  return glyphs.get(type);
}

export function labelHeight(site) {
  const mountain = site.kind === 'mountain';
  const measured = mountain ? site.osmElevation != null : ['reference', 'height'].includes(site.heightSource);
  const value = mountain ? (site.osmElevation ?? site.elevation) : site.height;
  if (!Number.isFinite(value)) return '';
  return (
    (mountain ? '海拔' : site.kind === 'roof' ? '楼高' : '桥高') +
    (measured ? ' ' : '约 ') +
    Number(value.toFixed(1)) +
    ' m'
  );
}

export function siteFromHit(hit) {
  const { street, building, point } = hit;
  if (building)
    return {
      kind: 'roof',
      name: building.name || '未命名楼宇',
      ...point,
      center: { lat: building.lat, lng: building.lng },
      height: building.height,
      heightSource: building.source,
    };
  if (!street?.bridge) return null;
  return {
    ...point,
    kind: street.footbridge ? 'footbridge' : 'bridge',
    name: street.name || (street.footbridge ? '人行天桥' : '高架桥'),
    height: street.height,
    heightSource: street.heightSource,
    streetId: street.id,
    roadKind: street.kind,
    footbridge: street.footbridge,
    bridge: true,
  };
}

function markerBounds(p) {
  return (
    p.bounds ?? [
      [p.lat, p.lng],
      [p.lat, p.lng],
    ]
  );
}

// The worker clusters each type on a geographic grid. Different layers, or
// adjacent cells on a tilted map, can still land on the same screen pixels.
export function groupMarkers(markers, spacing) {
  const cells = new Map();
  const visible = [];
  for (const { x, y, p } of markers) {
    const col = Math.floor(x / spacing);
    const row = Math.floor(y / spacing);
    let match;
    let shortest = spacing * spacing;
    for (let i = col - 1; i <= col + 1; i++) {
      for (let j = row - 1; j <= row + 1; j++) {
        const cell = cells.get(i + ':' + j);
        if (!cell) continue;
        for (const item of cell) {
          const distance = (item.x - x) ** 2 + (item.y - y) ** 2;
          if (distance < shortest) {
            match = item;
            shortest = distance;
          }
        }
      }
    }
    if (!match) {
      const key = col + ':' + row;
      if (!cells.has(key)) cells.set(key, []);
      const anchor = { x, y, p };
      cells.get(key).push(anchor);
      visible.push(anchor);
      continue;
    }
    const previous = match.p;
    const [lo, hi] = markerBounds(previous);
    const [southwest, northeast] = markerBounds(p);
    const kinds = previous.kinds ?? [previous.kind];
    // A group's bounds can contain neighbouring sites that weren't clicked.
    // Keep the exact worker markers for the group's paged result list.
    const groups = previous.groups ?? [previous];
    groups.push(p);
    match.p = {
      cluster: true,
      groups,
      kind: previous.kind,
      // Preserve the anchor's projection when zooming into elevated sites.
      lat: previous.lat,
      lng: previous.lng,
      height: previous.height,
      bridge: previous.bridge,
      kinds: kinds.includes(p.kind) ? kinds : [...kinds, p.kind],
      count: (previous.count ?? 1) + (p.count ?? 1),
      bounds: [
        [Math.min(lo[0], southwest[0]), Math.min(lo[1], southwest[1])],
        [Math.max(hi[0], northeast[0]), Math.max(hi[1], northeast[1])],
      ],
    };
  }
  return visible;
}

// Draw the points in a single pass. The hit index is in CSS pixels, shared
// by the flat map and the tilted surface. Only the camera changes on pan.
export function createSiteOverlay(canvas, project, state) {
  const ctx = canvas.getContext('2d');
  let sites = [],
    hits = [],
    selected;
  let focused = false,
    zoom = 13,
    tilted = false;
  for (const key of Object.keys(types)) symbol(key).onload = draw;
  const projectSite = (p) => project(p, p.height || 0);
  function draw() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    hits = [];
    const pins = [project(state.shot.camera)];
    if (!Number.isFinite(state.freeBearing)) pins.push(project(state.target));
    const closeToPin = (x, y) => pins.some((p) => Math.abs(p.x - x) < 30 && Math.abs(p.y - y) < 36);
    const dense = zoom >= 16.25;
    const painted = new Set();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '600 11px -apple-system,Arial,sans-serif';
    const markers = [];
    for (const p of sites) {
      const { x, y } = projectSite(p);
      if (x < -20 || x > w + 20 || y < -20 || y > h + 20 || !Number.isFinite(x + y)) continue;
      if (!focused && (closeToPin(x, y) || (tilted && p.kind === 'roof'))) continue;
      if (!focused && !dense) {
        const cell = Math.floor(x / 33) + ':' + Math.floor(y / 33);
        if (painted.has(cell)) continue;
        painted.add(cell);
      }
      markers.push({ p, x, y });
    }
    const spacing = zoom < 16.5 ? 44 : zoom < 18 ? 33 : 24;
    const visible = focused ? groupMarkers(markers, zoom < 20 ? spacing : 16) : markers;
    for (const { p, x, y } of visible) {
      const kind = types[p.kind];
      const cluster = p.cluster;
      const prominent = focused || (!dense && !tilted);
      const radius = cluster ? Math.min(18, 10 + Math.log10(p.count) * 2.3) : prominent ? 9.5 : dense ? 5 : 7;
      const text = cluster ? (p.count >= 1000 ? (p.count / 1000).toFixed(1) + 'k' : String(p.count)) : '';
      const width = cluster ? Math.max(radius * 2, ctx.measureText(text).width + 10) : radius * 2;
      ctx.beginPath();
      ctx.roundRect(x - width / 2, y - radius, width, radius * 2, cluster ? radius : radius * 0.78);
      const mixed = p.kinds?.length > 1;
      ctx.fillStyle = mixed ? '#233b53' : kind.color;
      const faded = focused && selected && !selected.cluster && p.id !== selected.id;
      ctx.globalAlpha = faded ? 0.45 : focused ? 1 : 0.91;
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = prominent || cluster ? 1.9 : 1.2;
      ctx.stroke();
      if (mixed) {
        const arc = (2 * Math.PI) / p.kinds.length;
        for (const [i, key] of p.kinds.entries()) {
          const start = i * arc - Math.PI / 2;
          ctx.beginPath();
          ctx.arc(x, y, radius - 1, start, start + arc);
          ctx.strokeStyle = types[key].color;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }
      if (text) {
        ctx.fillStyle = 'white';
        ctx.fillText(text, x, y + 0.5);
      } else if (prominent && symbol(p.kind).naturalWidth)
        ctx.drawImage(symbol(p.kind), x - 6, y - 6, 12, 12);
      ctx.globalAlpha = 1;
      hits.push({ p, x, y, r: Math.max(focused ? 15 : 10, width / 2 + 2) });
    }
    if (
      selected &&
      (!selected.cluster ||
        visible.some(
          ({ p }) =>
            p.cluster && p.lat === selected.lat && p.lng === selected.lng && p.count === selected.count,
        ))
    ) {
      const { x, y } = projectSite(selected);
      const color = types[selected.kind].color;
      ctx.beginPath();
      ctx.arc(x, y, selected.cluster ? 21 : 16, 0, Math.PI * 2);
      ctx.strokeStyle = 'white';
      ctx.lineWidth = 6;
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      ctx.stroke();
      if (!selected.cluster) {
        ctx.fillStyle = color + '32';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x, y, 6, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
    canvas.dataset.visible = String(hits.length);
  }
  function at(x, y, extra = 0) {
    let best,
      dist = Infinity;
    for (const hit of hits) {
      const d = Math.hypot(hit.x - x, hit.y - y);
      if (d < dist && d < hit.r + extra) {
        dist = d;
        best = hit.p;
      }
    }
    return best;
  }
  return {
    draw,
    at,
    select(p) {
      selected = p;
      draw();
    },
    set(points, options) {
      sites = points;
      focused = options.focused;
      zoom = options.zoom;
      tilted = options.tilted;
      draw();
    },
  };
}
