// All layer dimensions below are CSS pixels. Labels compete for space across
// cell boundaries, so a road or a place only receives one label per viewport.
const roads = ['walk', 'service', 'local', 'tertiary', 'link', 'secondary', 'primary', 'express'];
const roadStyle = {
  walk: [14.5, 1, '#fffdf9'],
  service: [12.65, 1.7, '#fff'],
  local: [11.75, 2.6, '#fff'],
  tertiary: [11.75, 4, '#fff'],
  link: [11.25, 2.8, '#fff9e9'],
  secondary: [10, 5, '#fff'],
  primary: [8, 5.7, '#fffdf5'],
  express: [8, 5.6, '#ffe4a9'],
};
const labelRules = {
  city: [8, 19, '#54575e'],
  station: [10.3, 13, '#526e91'],
  town: [10, 14, '#636a73'],
  suburb: [11.1, 15, '#5d636c'],
  park: [11.2, 12, '#45825f'],
  water: [11, 12, '#4380aa'],
  metro: [12.4, 12, '#69788b'],
  neighbourhood: [13, 12, '#747b83'],
  quarter: [12, 13, '#686f7b'],
  village: [12.2, 12, '#6a717a'],
  sight: [13.5, 12, '#937658'],
  poi: [14, 12, '#726d7e'],
  site: [15.35, 12, '#696870'],
  express: [11.1, 11, '#8c7759'],
  primary: [12, 11, '#747a80'],
  secondary: [12.7, 11, '#727983'],
  tertiary: [13.6, 11, '#7e8388'],
  local: [14.75, 11, '#80838a'],
};

export function drawMap(ctx, features, { origin, scale, size, zoom, terrain, reserved }) {
  const xs = (x) => (x - origin.x) * scale;
  const ys = (y) => (y - origin.y) * scale;
  const factor = Math.max(0.28, Math.min(3.6, 2 ** ((zoom - 13) * 0.42)));
  const paths = {};
  const labels = {};
  for (const f of features) {
    const { kind, name, rings } = f;
    if (roadStyle[kind] && zoom < roadStyle[kind][0]) continue;
    if (rings[0].length > 2) {
      const path = (paths[kind] ||= new Path2D());
      for (const ring of rings) {
        path.moveTo(xs(ring[0]), ys(ring[1]));
        for (let i = 2; i < ring.length; i += 2) path.lineTo(xs(ring[i]), ys(ring[i + 1]));
      }
    }
    if (name && labelRules[kind] && zoom >= labelRules[kind][0] && /[\u3400-\u9fff]/.test(name)) {
      (labels[kind] ||= []).push(f);
    }
  }

  function fill(k, color) {
    if (!paths[k]) return;
    ctx.fillStyle = color;
    ctx.fill(paths[k]);
  }
  function stroke(k, color, width) {
    if (!paths[k]) return;
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke(paths[k]);
  }
  ctx.lineJoin = ctx.lineCap = 'round';
  fill('block', terrain ? '#f6f1e938' : '#eae9e5');
  fill('wood', terrain ? '#8daf7852' : '#c0dfc2');
  fill('park', terrain ? '#9dc78675' : '#c5e5c5');
  fill('water', '#a6d6ee');
  stroke('river', '#a6d6ee', Math.max(1.4, 3.5 * factor));
  fill('building', terrain ? '#85796738' : '#dad9d5');
  stroke('building', '#b3b0ab6b', 0.65);
  stroke('rail', '#c7c6c2', 1.8 * factor);
  ctx.setLineDash([3.5, 4]);
  stroke('rail', '#f5f3f0', 0.85 * factor);
  ctx.setLineDash([]);
  ctx.globalAlpha = terrain ? 0.72 : 1;
  for (const k of roads) {
    const [, width] = roadStyle[k];
    if (width >= 3.5) stroke(k, k === 'express' ? '#e9c98c' : '#dbdad6', width * factor + 1.3);
  }
  for (const k of roads) {
    const [, width, color] = roadStyle[k];
    stroke(k, color, width * factor);
  }
  ctx.globalAlpha = 1;
  const used = new Set();
  const occupied = [...reserved];
  ctx.globalAlpha = terrain ? 0.96 : 0.91;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const [kind, [, fs, color]] of Object.entries(labelRules)) {
    if (!labels[kind]) continue;
    const fontSize = fs + (zoom >= 15 ? 1 : 0);
    const isRoad = !!roadStyle[kind];
    const isArea = kind === 'park' || kind === 'water';
    const heavy = fs > 13 || kind === 'station';
    const weight = heavy ? 600 : 500;
    ctx.font = `${weight} ${fontSize}px "PingFang SC","Microsoft YaHei",sans-serif`;
    labels[kind].sort(
      (a, b) => b.east - b.west + b.south - b.north - (a.east - a.west + a.south - a.north),
    );
    for (const f of labels[kind]) {
      let text = f.name.replace(/街道$/, '');
      if (kind === 'station' && !text.endsWith('站')) text += '站';
      if (used.has(text) || text.length > (zoom < 14 ? 9 : 16)) continue;
      const length = text.length * fontSize;
      if (isArea && Math.max(f.east - f.west, f.south - f.north) * scale < length * 0.85) continue;
      let x = xs((f.west + f.east) / 2),
        y = ys((f.north + f.south) / 2);
      let angle = 0;
      if (isRoad) {
        const line = f.rings[0];
        const dx = (line.at(-2) - line[0]) * scale,
          dy = (line.at(-1) - line[1]) * scale;
        if (Math.hypot(dx, dy) < length * 0.87) continue;
        angle = Math.atan2(dy, dx);
        if (angle > Math.PI / 2) angle -= Math.PI;
        if (angle < -Math.PI / 2) angle += Math.PI;
        const i = Math.floor((line.length - 2) / 4) * 2;
        if (i > 0) {
          x = xs(line[i]);
          y = ys(line[i + 1]);
        }
      }
      if (x < 0 || x > size.x || y < 0 || y > size.y) continue;
      const pad = zoom < 12 ? 19 : isRoad ? 15 : 13;
      const w = (Math.abs(Math.cos(angle)) * length) / 2 + pad + 5;
      const h = (Math.abs(Math.sin(angle)) * length) / 2 + pad + 4;
      if (occupied.some((a) => Math.abs(x - a.x) < a.w + w && Math.abs(y - a.y) < a.h + h)) continue;
      occupied.push({ x, y, w, h });
      used.add(text);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      if (Math.abs(angle) > 1.3) {
        ctx.rotate(-angle);
        const chars = [...text];
        chars.forEach((char, i) => print(char, 0, (i - (chars.length - 1) / 2) * fontSize));
      } else {
        if (kind === 'station' || kind === 'metro' || kind === 'sight' || kind === 'park') {
          const cx = -length / 2 - 8;
          const tone = { station: '#6c8fb5', metro: '#7e9dbb', sight: '#c79962', park: '#69a97c' }[kind];
          ctx.beginPath();
          ctx.arc(cx, 0, 5.6, 0, 2 * Math.PI);
          ctx.fillStyle = tone;
          ctx.fill();
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.fillStyle = 'white';
          if (kind === 'park') {
            ctx.beginPath();
            ctx.moveTo(cx, -3.3);
            ctx.lineTo(cx - 2.7, 1.3);
            ctx.lineTo(cx + 2.7, 1.3);
            ctx.fill();
            ctx.fillRect(cx - 0.5, 1, 1, 1.7);
          } else {
            ctx.font = 'bold 7px Arial';
            ctx.fillText(kind === 'metro' ? 'M' : '·', cx, 0.5);
            ctx.font = `${weight} ${fontSize}px "PingFang SC","Microsoft YaHei",sans-serif`;
          }
        }
        print(text, 0, 0);
      }
      ctx.restore();
    }
    function print(text, x, y) {
      ctx.strokeStyle = '#ffffffed';
      ctx.lineWidth = heavy ? 3.5 : 3;
      ctx.strokeText(text, x, y);
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
    }
  }
}
