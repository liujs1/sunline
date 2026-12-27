import L from 'leaflet';
import { dailyTrack } from './timeline.js';
import { skyAt } from './planning.js';

const RAD = Math.PI / 180;
const colors = { sun: '#ee7815', moon: '#526ec6' };

export function trackRadius(width, height) {
  return width < 760 ? Math.min(76, width * 0.19) : Math.min(134, width * 0.103, height * 0.16);
}

// The horizon is the outer edge of the sky disk, the zenith at the observer.
// Project the coordinates only, keeping the hour dots and labels upright.
function skyPoint(sample, radius, bearing, tilt) {
  const r = radius * (1 - Math.max(0, sample.altitude) / 90);
  const a = (sample.azimuth - bearing) * RAD;
  return [r * Math.sin(a), -r * Math.cos(a) * tilt];
}
export function drawTrack(body, state, radius, { bearing = 0, pitch = 0 } = {}) {
  const color = colors[body];
  const tilt = Math.cos(pitch * RAD);
  const samples = dailyTrack(body, state.date, state.shot.camera);
  const points = [],
    labels = [];
  let next = true;
  for (const s of samples) {
    if (s.altitude < -0.83) {
      next = true;
      continue;
    }
    const [x, y] = skyPoint(s, radius, bearing, tilt);
    points.push((next ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1));
    next = false;
    if (s.minute % 60 === 0 && s.minute < 1440) {
      labels.push(`<circle cx="${x}" cy="${y}" r="2.5" stroke="white" fill="${color}" />`);
      if (s.minute % 180 === 0 && radius >= 100 && Math.hypot(x, y) > 46) {
        labels.push(
          `<text x="${x * 1.15}" y="${y * 1.15 + 4}" text-anchor="middle" fill="${color}">${String(s.minute / 60).padStart(2, '0')}</text>`,
        );
      }
    }
  }
  const current = skyAt(body, state.shot.instant, state.shot.camera);
  const [cx, cy] = skyPoint(current, radius, bearing, tilt);
  const line = points.join(' ');
  const dot =
    current.altitude >= -0.83
      ? `<circle cx="${cx}" cy="${cy}" r="5" stroke="white" stroke-width="2" fill="${color}" />`
      : '';
  return `<g class="track-${body}"><path d="${line}" fill="none" stroke="#fff" stroke-width="5" opacity=".85"/><path d="${line}" fill="none" stroke="${color}" stroke-width="2.4"/>${labels.join('')}${dot}</g>`;
}

export function skyOverlay(map, state) {
  const layer = L.marker(state.shot.camera, {
    interactive: false,
    keyboard: false,
    zIndexOffset: -1500,
    icon: L.divIcon({
      className: 'sky-disc',
      iconSize: [0, 0],
      html: '<svg width="1" height="1" overflow="visible" aria-hidden="true"></svg>',
    }),
  }).addTo(map);
  const svg = layer.getElement().firstChild;
  let frame;
  return () => {
    layer.setLatLng(state.shot.camera);
    cancelAnimationFrame(frame);
    const ids = ['sun', 'moon'].filter((id) => state[id + 'Track']);
    if (!ids.length) {
      svg.replaceChildren();
      return;
    }
    frame = requestAnimationFrame(() => {
      const size = map.getSize();
      const radius = trackRadius(size.x, size.y);
      svg.innerHTML = ids.map((id) => drawTrack(id, state, radius)).join('');
    });
  };
}
