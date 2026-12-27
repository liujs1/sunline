// Mapzen/USGS Terrain Tiles. See scripts/build-dem.py for the two grid resolutions
// and how elevated surfaces in built-up areas are filtered.
function readGrid(data, offset) {
  // Little-endian header, followed by signed height deltas reset at each row.
  const [zoom, west, north, width, height, cellsPerTile, unit] = Array.from(
    { length: 7 },
    (_, i) => data.getUint16(offset + 2 * i, true),
  );
  offset += 14;
  const count = width * height;
  if (width < 2 || height < 2 || !cellsPerTile || !unit || offset + count * 2 > data.byteLength) {
    throw new Error('地形高程数据不完整');
  }
  const samples = new Int16Array(count);
  let minimum = Infinity;
  let maximum = -Infinity;
  for (let row = 0; row < count; row += width) {
    let elevation = 0;
    for (let col = 0; col < width; col++) {
      elevation += data.getInt16(offset, true) * unit;
      samples[row + col] = elevation;
      minimum = Math.min(minimum, elevation);
      maximum = Math.max(maximum, elevation);
      offset += 2;
    }
  }

  // Grid values refer to pixel centers. Extend the outer half-cell to the edge.
  function sample(x, y) {
    x = Math.max(0, Math.min(width - 1, x - 0.5));
    y = Math.max(0, Math.min(height - 1, y - 0.5));
    const col = Math.min(width - 2, Math.floor(x));
    const row = Math.min(height - 2, Math.floor(y));
    const i = row * width + col;
    const fx = x - col;
    const fy = y - row;
    const top = samples[i] * (1 - fx) + samples[i + 1] * fx;
    const bottom = samples[i + width] * (1 - fx) + samples[i + width + 1] * fx;
    return top * (1 - fy) + bottom * fy;
  }
  return {
    sample,
    minimum,
    maximum,
    offset,
    width,
    height,
    scale: 2 ** zoom * cellsPerTile,
    left: west * cellsPerTile,
    top: north * cellsPerTile,
  };
}

async function fetchElevation(base) {
  const response = await fetch(base + '/terrain/dem.bin');
  if (!response.ok) throw new Error('地形高程数据加载失败');
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  const data = new DataView(await new Response(stream).arrayBuffer());
  const region = readGrid(data, 0);
  const urban = readGrid(data, region.offset);

  function elevation(lat, lng) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) >= 90) return null;
    const x = (lng + 180) / 360;
    const y = (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;
    const rx = x * region.scale - region.left;
    const ry = y * region.scale - region.top;
    if (rx < -1e-8 || ry < -1e-8 || rx > region.width + 1e-8 || ry > region.height + 1e-8) {
      return null;
    }

    const ux = x * urban.scale - urban.left;
    const uy = y * urban.scale - urban.top;
    const edge = Math.min(ux, uy, urban.width - ux, urban.height - uy);
    if (edge <= 0) return region.sample(rx, ry);
    if (edge >= 32) return urban.sample(ux, uy);

    // Blend only the outer ~940 m of the detailed grid to avoid a cliff at the seam.
    const t = edge / 32;
    const weight = t * t * (3 - 2 * t);
    return urban.sample(ux, uy) * weight + region.sample(rx, ry) * (1 - weight);
  }
  elevation.minimum = Math.min(region.minimum, urban.minimum);
  elevation.maximum = Math.max(region.maximum, urban.maximum);
  return elevation;
}

const pending = new Map();

/** Load once, then sample WGS84 latitude/longitude synchronously in meters above sea level. */
export async function loadElevation({ base = '' } = {}) {
  if (!pending.has(base)) {
    pending.set(base, fetchElevation(base).catch((error) => {
      pending.delete(base);
      throw error;
    }));
  }
  return pending.get(base);
}
