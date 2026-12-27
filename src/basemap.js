import L from 'leaflet';
import { drawMap } from './cartography.js';
import { regions } from './regions.js';

// Coordinates in a cell are pixel deltas at zoom 18, including polygon holes.
function decode([id, kind, name, ...rings]) {
  let west = Infinity,
    north = Infinity,
    east = -Infinity,
    south = -Infinity;
  for (const path of rings) {
    for (let i = 0; i < path.length; i += 2) {
      if (i) {
        path[i] += path[i - 2];
        path[i + 1] += path[i - 1];
      }
      west = Math.min(west, path[i]);
      east = Math.max(east, path[i]);
      north = Math.min(north, path[i + 1]);
      south = Math.max(south, path[i + 1]);
    }
  }
  return { id, kind, name, rings, west, east, north, south };
}

async function loadCell(base, name, signal) {
  const response = await fetch(`${base}/map/${name}.bin`, { signal });
  if (!response.ok) throw new Error(name);
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  return (await new Response(stream).json()).map(decode);
}

const CityLayer = L.Layer.extend({
  initialize(region, terrain) {
    this.region = region;
    this.terrain = terrain;
  },
  onAdd(map) {
    this.cache = new Map();
    this.requests = new AbortController();
    this.version = 0;
    this.canvas = L.DomUtil.create('canvas', 'leaflet-zoom-animated city-canvas', map.getPane('tilePane'));
    this.refresh();
  },
  onRemove() {
    this.version++;
    this.requests.abort();
    this.canvas.remove();
  },
  async loadInventory() {
    const response = await fetch(this.region.base + '/map/index.json', { signal: this.requests.signal });
    if (!response.ok) throw new Error(`地图索引加载失败 (${response.status})`);
    return new Set(await response.json());
  },
  getEvents() {
    return { moveend: this.refresh, zoomanim: this.animate };
  },
  animate({ zoom, center }) {
    if (!this.anchor) return;
    const ratio = this._map.getZoomScale(zoom, this.sheetZoom);
    const position = this._map._latLngToNewLayerPoint(this.anchor, zoom, center);
    L.DomUtil.setTransform(this.canvas, position, ratio);
  },
  fetch(name) {
    const hit = this.cache.get(name);
    this.cache.delete(name);
    const cell =
      hit ||
      loadCell(this.region.base, name, this.requests.signal).catch((error) => {
        if (this.cache.get(name) === cell) this.cache.delete(name);
        throw error;
      });
    this.cache.set(name, cell);
    if (this.cache.size > 46) this.cache.delete(this.cache.keys().next().value);
    return cell;
  },
  async refresh() {
    const map = this._map;
    const id = ++this.version;
    const zoom = map.getZoom();
    const layers = zoom < 11.75 ? ['wide'] : zoom < 14.5 ? ['city'] : ['city', 'detail'];
    const scale = 2 ** (zoom - 18);
    const padding = map.getSize().multiplyBy(0.14).round();
    const size = map.getSize().add(padding.multiplyBy(2));
    const origin = map.getPixelBounds().min.subtract(padding).divideBy(scale);
    const end = origin.add(size.divideBy(scale));
    try {
      this.inventory ??= this.loadInventory().catch((error) => {
        this.inventory = null;
        throw error;
      });
      const inventory = await this.inventory;
      if (id !== this.version) return;
      const jobs = [];
      for (const layer of layers) {
        const step = layer === 'wide' ? 131072 : 16384;
        for (let x = Math.floor(origin.x / step); x <= Math.floor(end.x / step); x++) {
          for (let y = Math.floor(origin.y / step); y <= Math.floor(end.y / step); y++) {
            const key = `${layer}-${x}-${y}`;
            if (inventory.has(key)) jobs.push(this.fetch(key));
          }
        }
      }
      const cells = await Promise.all(jobs);
      if (id !== this.version || map.getZoom() !== zoom) return;
      const features = new Map();
      for (const cell of cells) {
        for (const f of cell) {
          if (f.east >= origin.x && f.west <= end.x && f.south >= origin.y && f.north <= end.y)
            features.set(f.id, f);
        }
      }
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.canvas.width = size.x * dpr;
      this.canvas.height = size.y * dpr;
      this.canvas.style.width = size.x + 'px';
      this.canvas.style.height = size.y + 'px';
      this.sheetZoom = zoom;
      this.anchor = map.unproject(origin, 18);
      L.DomUtil.setPosition(this.canvas, map.latLngToLayerPoint(this.anchor));
      const ctx = this.canvas.getContext('2d');
      ctx.scale(dpr, dpr);
      const reserved = (this.zones || []).map(([point, dx, dy, w, h]) => {
        const p = map.project(point, zoom).subtract(origin.multiplyBy(scale));
        return { x: p.x + dx, y: p.y + dy, w, h };
      });
      drawMap(ctx, features.values(), { origin, scale, size, zoom, terrain: this.terrain, reserved });
      this.fire('drawn', { count: features.size });
    } catch (error) {
      if (id === this.version && !this.requests.signal.aborted) this.fire('loaderror', { error });
    }
  },
});

export function createBasemap(map, notify, region = regions[0]) {
  let city, relief, timer;
  function setRegion(next) {
    if (city?.region.id === next.id) return;
    const terrain = city?.terrain ?? false;
    clearTimeout(timer);
    city?.remove();
    relief?.remove();
    const images = [next.id, 'urban'].map((name, i) => {
      const layer = L.imageOverlay(`${next.base}/terrain/${name}.webp`, next.terrainBounds[i], {
        pane: 'tilePane',
        zIndex: i + 1,
      });
      layer.on('error', () => {
        if (map.hasLayer(layer)) notify('地形图加载失败，请刷新重试');
      });
      return layer;
    });
    relief = L.layerGroup(images);
    if (terrain) relief.addTo(map);
    city = new CityLayer(next, terrain);
    city.on('loaderror', ({ error }) => {
      console.error(error);
      notify('地图加载失败，请使用新版浏览器并刷新重试');
    });
    city.addTo(map);
  }
  setRegion(region);
  function setTerrain(terrain) {
    if (terrain) relief.addTo(map);
    else relief.remove();
    city.terrain = terrain;
    city.refresh();
  }
  function reserve(zones) {
    city.zones = zones;
    clearTimeout(timer);
    timer = setTimeout(() => city.refresh(), 95);
  }
  return { setTerrain, reserve, setRegion };
}
