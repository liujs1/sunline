import { Body, Libration, RotationAxis } from 'astronomy-engine';
import { equatorial, moonPhase } from './astronomy.js';
import { RAD } from './optics.js';

// Bearing in the Moon's tangent plane, clockwise from increasing azimuth.
// The Sun can be behind the camera, so use its direction in 3D space.
function bearing(moon, other) {
  const angle = (other.azimuth - moon.azimuth) * RAD;
  const h = moon.altitude * RAD;
  const alt = other.altitude * RAD;
  const x = Math.cos(alt) * Math.sin(angle);
  const y = Math.sin(alt) * Math.cos(h) - Math.cos(alt) * Math.sin(h) * Math.cos(angle);
  return Math.atan2(-y, x);
}

let previous, disk;

function moonDisk(size, map, projected, sun, settings, brightness, darkness) {
  const { position: moon, direction, depth, rotation, pixels, radius, majorRadius } = projected;
  const key = [size, +sun.at, settings.camera.lat, settings.camera.lng, settings.yaw, settings.pitch].join('/');
  if (previous === key) return disk;
  disk ??= document.createElement('canvas');
  disk.width = disk.height = size;
  const ctx = disk.getContext('2d');
  const image = ctx.createImageData(size, size);
  const axis = RotationAxis(Body.Moon, sun.at);
  const pole = bearing(moon, equatorial(axis.ra, axis.dec, sun.at, settings.camera));
  const northX = Math.cos(pole),
    northY = Math.sin(pole);
  const { elat, elon } = Libration(sun.at);
  const sin = Math.sin(elat * RAD),
    cos = Math.cos(elat * RAD);
  const angle = bearing(moon, sun);
  const lz = 2 * brightness - 1;
  const scale = Math.sqrt(Math.max(0, 1 - lz * lz));
  const lx = Math.cos(angle) * scale,
    ly = Math.sin(angle) * scale;
  const warm = Math.max(0, 1 - moon.altitude / 14);
  // Express screen rays in the radial/transverse frame of the ellipse.
  // Resolve the local direction of increasing azimuth in the same basis.
  const sine = Math.sin(moon.angularRadius * RAD);
  const radial = Math.hypot(direction[0], direction[1]);
  const origin = radial * depth / (depth * depth - sine * sine);
  const az = (moon.azimuth - settings.yaw) * RAD;
  const right = Math.cos(az);
  const down = -Math.sin(az) * Math.sin(settings.pitch * RAD);
  const forward = -Math.sin(az) * Math.cos(settings.pitch * RAD);
  const eastU = depth * (right * Math.cos(rotation) + down * Math.sin(rotation)) - radial * forward;
  const eastV = down * Math.cos(rotation) - right * Math.sin(rotation);
  for (let j = 0; j < size; j++) {
    const row = ((j + 0.5) * 2) / size - 1;
    const rayV = row * radius / pixels;
    for (let i = 0; i < size; i++) {
      const col = ((i + 0.5) * 2) / size - 1;
      if (col * col + row * row > 1) continue;
      // Intersect the inverse-projected sensor ray with the near lunar
      // surface. The terminator and albedo then follow the same projection.
      const rayU = origin + col * majorRadius / pixels;
      const norm = 1 / Math.sqrt(1 + rayU * rayU + rayV * rayV);
      const du = (depth * rayU - radial) * norm;
      const dv = rayV * norm;
      const axisDepth = (depth + radial * rayU) * norm;
      const chord = Math.sqrt(Math.max(0, sine * sine - du * du - dv * dv));
      const distance = (axisDepth - chord) / sine;
      const x = distance * (du * eastU + dv * eastV);
      const y = distance * (dv * eastU - du * eastV);
      const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
      const light = x * lx + y * ly + z * lz;
      const north = x * northX + y * northY;
      const east = -x * northY + y * northX;
      const lat = Math.asin(north * cos + z * sin);
      const lon = Math.atan2(east, z * cos - north * sin) + elon * RAD;
      const u = Math.floor((0.5 + lon / (2 * Math.PI)) * map.width);
      const v = Math.min(map.height - 1, Math.floor((0.5 - lat / Math.PI) * map.height));
      const albedo = map.data[4 * (u + map.width * v)] / 190;
      const shade = light > 0 ? 132 + 102 * Math.sqrt(light) : 16;
      const offset = (j * size + i) * 4;
      image.data[offset] = albedo * shade * 1.08;
      image.data[offset + 1] = albedo * shade * (1.03 - warm * 0.2);
      image.data[offset + 2] = albedo * shade * (0.99 - warm * 0.43);
      image.data[offset + 3] = 255 * (light > 0 ? 0.65 + 0.35 * darkness : darkness);
    }
  }
  ctx.putImageData(image, 0, 0);
  previous = key;
  return disk;
}

export function drawMoon(ctx, map, moon, sun, settings, darkness) {
  const { width, height } = ctx.canvas;
  const { x, y, radius, majorRadius, rotation } = moon;
  if (!radius || x < -majorRadius || x > width + majorRadius || y < -majorRadius || y > height + majorRadius) return;
  const { fraction } = moonPhase(sun.at);
  const size = Math.min(settings.quick ? 288 : 1024, Math.max(64, Math.ceil(2.2 * majorRadius)));
  const image = moonDisk(size, map, moon, sun, settings, fraction, darkness);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotation);
  ctx.scale(majorRadius, radius);
  if (darkness > 0 && fraction > 0.01) {
    const halo = ctx.createRadialGradient(0, 0, 1, 0, 0, 9);
    halo.addColorStop(0, '#d5e3ff66');
    halo.addColorStop(0.2, '#c2dbff26');
    halo.addColorStop(1, '#93bdff00');
    ctx.globalAlpha = fraction * darkness;
    ctx.fillStyle = halo;
    ctx.fillRect(-9, -9, 18, 18);
    ctx.globalAlpha = 1;
  }
  ctx.drawImage(image, -1, -1, 2, 2);
  ctx.restore();
}
