// In an orthographic view the altitude of a ground point changes only its
// screen Y. Warp the road and land texture together, back to front, so the
// folds of a nearby ridge hide the surface behind it.
const textures = new WeakMap();

function texture(canvas, w, h) {
  let context = textures.get(canvas);
  if (!context) {
    const layer = typeof OffscreenCanvas === 'function'
      ? new OffscreenCanvas(w, h)
      : canvas.ownerDocument.createElement('canvas');
    context = layer.getContext('2d', { willReadFrequently: true });
    textures.set(canvas, context);
  }
  if (context.canvas.width !== w) context.canvas.width = w;
  if (context.canvas.height !== h) context.canvas.height = h;
  return context;
}

function reliefGrid(lens, w, h, pad, ratio, step) {
  const cols = Math.ceil(w / step) + 1, rows = Math.ceil((h + 2 * pad) / step) + 1;
  const heights = new Float32Array(cols * rows);
  const light = new Float32Array(cols * rows);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const p = lens.flatPoint(col * step / ratio, (row * step - pad) / ratio);
      heights[row * cols + col] = lens.terrain(p.lat, p.lng) ?? lens.seaLevel;
    }
  }
  const slope = ratio * lens.scale / step;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const i = row * cols + col;
      const east = heights[col + 1 < cols ? i + 1 : i] - heights[col ? i - 1 : i];
      const south = heights[row + 1 < rows ? i + cols : i] - heights[row ? i - cols : i];
      const hills = Math.min(1, Math.max(0, (heights[i] - 40) / 180));
      light[i] = Math.tanh((east + south * lens.tilt) * slope * 1.35) * (7 + 35 * hills);
    }
  }
  return { heights, light, cols, rows };
}

export function drawGround(ctx, lens, quick, paint) {
  if (!lens.terrain) {
    paint(ctx);
    return;
  }
  const ratio = Math.min(ctx.canvas.width / lens.width, quick ? 0.68 : 1.3);
  const w = Math.round(lens.width * ratio), h = Math.round(lens.height * ratio);
  const step = quick ? 13 : 6;
  const rise = lens.rise * ratio * lens.relief;
  const pad = Math.min(Math.ceil(rise * 1800), Math.ceil(h / 3));
  const layer = texture(ctx.canvas, w, h + 2 * pad);
  layer.setTransform(ratio, 0, 0, ratio, 0, pad);
  layer.fillStyle = '#e6e9de';
  layer.fillRect(0, -pad / ratio, lens.width + 1, lens.height + 2 * pad / ratio + 1);
  paint(layer);
  const source = layer.getImageData(0, 0, w, h + 2 * pad).data;
  const output = layer.createImageData(w, h);
  const pixels = output.data;
  const { heights, light, cols, rows } = reliefGrid(lens, w, h, pad, ratio, step);
  for (let x = 0; x < w; x++) {
    const col = Math.floor(x / step);
    const tx = x / step - col;
    let previousHeight = heights[col] + tx * (heights[col + 1] - heights[col]);
    let previousLight = light[col] + tx * (light[col + 1] - light[col]);
    let from = -pad - (previousHeight - lens.seaLevel) * rise;
    for (let row = 1; row < rows; row++) {
      const i = row * cols + col;
      const altitude = heights[i] + tx * (heights[i + 1] - heights[i]);
      const shade = light[i] + tx * (light[i + 1] - light[i]);
      const to = row * step - pad - (altitude - lens.seaLevel) * rise;
      const end = Math.min(h, Math.ceil(to));
      for (let y = Math.max(0, Math.ceil(from)); y < end; y++) {
        const t = (y - from) / (to - from);
        const level = previousHeight + (altitude - previousHeight) * t;
        const hills = Math.min(1, Math.max(0, (level - 50) / 450));
        const illumination = previousLight + (shade - previousLight) * t;
        const sy = Math.min(h + pad * 2 - 1, Math.floor((row - 1 + t) * step));
        const src = (sy * w + x) * 4, dest = (y * w + x) * 4;
        pixels[dest] = source[src] + illumination - hills * 35;
        pixels[dest + 1] = source[src + 1] + illumination - hills * 17;
        pixels[dest + 2] = source[src + 2] + illumination - hills * 30;
        pixels[dest + 3] = 255;
      }
      previousHeight = altitude;
      previousLight = shade;
      from = to;
    }
  }
  layer.putImageData(output, 0, 0);
  ctx.drawImage(layer.canvas, 0, 0, w, h, 0, 0, lens.width, lens.height);
}
