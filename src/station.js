import { destination, measure } from './geo.js';
import { wrap, wrapDelta, clamp } from './planning.js';

const compass = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
const vertex = ([lng, lat]) => ({ lat, lng });

// OSM footprint outlines in the local bundle are counterclockwise. With
// azimuth measured clockwise, the outer normal lies 90° to the right.
export function facades(building, target) {
  const ring = building.ring;
  const bearing = measure(building, target).bearing;
  return ring
    .map((p, i) => {
      const a = vertex(p),
        b = vertex(ring[(i + 1) % ring.length]);
      const edge = measure(a, b);
      const normal = wrap(edge.bearing + 90);
      const length = edge.distance * 1000;
      const caption =
        compass[Math.round(normal / 45) % 8] +
        '向 · ' +
        normal.toFixed(0) +
        '° · ' +
        length.toFixed(1) +
        ' m';
      return {
        a,
        b,
        normal,
        length,
        caption,
        index: i,
        score: Math.abs(wrapDelta(bearing - normal)) + (length < 3 ? 100 : 0),
      };
    })
    .filter((f) => f.length > 0.05)
    .sort((a, b) => a.score - b.score);
}

export function facadePoint(face, bay, bays) {
  const t = clamp((bay - 0.5) / bays, 0, 1);
  const wall = {
    lat: face.a.lat + (face.b.lat - face.a.lat) * t,
    lng: face.a.lng + (face.b.lng - face.a.lng) * t,
  };
  return destination(wall, face.normal, 0.0009);
}

export function station(selection, params) {
  const { building, street, point } = selection;
  const { kind, clearance, level, storey, face, bay, bays, surface } = params;
  let eye = clearance,
    location = point,
    label = '地面';
  if (kind === 'window') {
    location = facadePoint(face, bay, bays);
    eye = (level - 1) * storey + clearance;
    label = level + ' 层楼梯窗 · 第 ' + bay + ' 格';
  } else if (kind === 'roof') {
    location = point ?? { lat: building.lat, lng: building.lng };
    eye += surface;
    label = '楼顶';
  } else if (kind === 'bridge' || kind === 'footbridge') {
    eye += surface;
    label = street.footbridge ? '人行天桥' : '桥面';
  }
  const name = building?.name || street?.name || '';
  label = [name, label, Number(eye.toFixed(1)) + ' m'].filter(Boolean).join(' · ');
  return {
    point: location,
    mount: {
      kind,
      eye: Number(eye.toFixed(2)),
      label,
      ...(kind === 'roof' ? { center: { lat: building.lat, lng: building.lng } } : {}),
      ...(['roof', 'bridge', 'footbridge'].includes(kind) ? { name, surface, clearance } : {}),
      ...(kind === 'window' ? { level, storey, side: face.index, bay, bays } : {}),
      ...(street ? { streetId: street.id } : {}),
    },
  };
}
