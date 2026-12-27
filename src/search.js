import { regions } from './regions.js';
import { categories, presetLocations, searchIndex } from './search-index.js';
import { icon } from './icons.js';

export function inRegion({ lat, lng }, region = regions[0]) {
  const [[south, west], [north, east]] = region.bounds;
  return lat >= south && lat <= north && lng >= west && lng <= east;
}

export function parsePoint(text) {
  const cleaned = text
    .normalize('NFKC')
    .trim()
    .replace(/°\s*[NE]?/gi, ' ');
  const parts = cleaned.trim().split(/[,，\s]+/);
  if (parts.length !== 2 || parts.some((s) => !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s))) return;
  let [lat, lng] = parts.map(Number);
  if (lat > 90) [lat, lng] = [lng, lat];
  return { lat, lng, name: '自定义目标' };
}

let worker;
let nextId = 0;
const jobs = new Map();
const recent = new Map();

function offlineFallback() {
  worker?.terminate();
  worker = null;
  for (const request of jobs.values()) request.fallback();
  jobs.clear();
}

function getWorker() {
  if (worker !== undefined) return worker;
  if (typeof Worker === 'undefined') return null;
  try {
    worker = new Worker(new URL('./search-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: { id, rows, error } }) => {
      const job = jobs.get(id);
      if (!job) return;
      jobs.delete(id);
      if (error) job.reject(new Error(error));
      else
        job.resolve(
          rows.map(([point, regionId]) => ({
            point,
            region: regions.find((r) => r.id === regionId),
          })),
        );
    };
    worker.onerror = worker.onmessageerror = offlineFallback;
    worker.postMessage({ warm: true });
  } catch {
    offlineFallback();
  }
  return worker;
}

/** Keep region object identity for callers that switch city by reference. */
export async function queryLocations(text, region = regions[0], kind = 'all', limit = 35) {
  if (limit <= 0) return [];
  const coord = parsePoint(text);
  if (coord) {
    const city = inRegion(coord, region) ? region : regions.find((r) => inRegion(coord, r));
    return city ? [{ point: { ...coord, kind: '坐标' }, region: city }] : [];
  }
  const presets = presetLocations(text, region, kind, limit);
  if (presets) return presets;
  const key = JSON.stringify([text, region.id, kind, limit]);
  if (recent.has(key)) return recent.get(key);
  const thread = getWorker();
  const result = new Promise((resolve, reject) => {
    const fallback = () => searchIndex(text, region, kind, limit).then(resolve, reject);
    if (!thread) return fallback();
    const id = ++nextId;
    jobs.set(id, { resolve, reject, fallback });
    thread.postMessage({ id, text, regionId: region.id, kind, limit });
  });
  recent.set(key, result);
  if (recent.size > 32) recent.delete(recent.keys().next().value);
  try {
    return await result;
  } catch (error) {
    if (recent.get(key) === result) recent.delete(key);
    throw error;
  }
}

// Composition may finish with both compositionend and a trailing input event.
// Attach Enter to the exact request, including its city and category. A new
// query or closing the surface cancels the old intent as well as its result.
export function locationLookup(input, { parameters, pending, display, submit, fail }) {
  let current,
    timer,
    composing = false;

  function cancel() {
    clearTimeout(timer);
    current = undefined;
    // Resetting an input while the picker closes can skip compositionend.
    composing = false;
  }
  async function run(request) {
    request.started = true;
    const { text, region, kind, limit } = request.params;
    let rows;
    try {
      rows = await queryLocations(text, region, kind, limit);
    } catch (error) {
      if (request === current) {
        cancel();
        fail(error.message);
      }
      return;
    }
    if (request !== current) return;
    request.ready = true;
    display(rows, request.params);
    if (request.enter) submit();
  }
  function refresh(immediate = true, enter = false) {
    const params = parameters();
    const key = JSON.stringify([params.text, params.region.id, params.kind, params.scope]);
    if (current?.key !== key) {
      cancel();
      current = { key, params, enter };
      pending();
    }
    const request = current;
    if (enter) request.enter = true;
    if (request.ready) {
      if (enter) submit();
      return;
    }
    if (request.started) return;
    clearTimeout(timer);
    if (immediate || !params.text) run(request);
    else timer = setTimeout(() => run(request), 65);
  }
  input.addEventListener('compositionstart', () => {
    cancel();
    composing = true;
  });
  input.addEventListener('compositionend', () => {
    if (!composing) return;
    composing = false;
    refresh(true);
  });
  input.addEventListener('input', (event) => {
    if (!event.isComposing && !composing) refresh(false);
  });
  input.addEventListener('focus', getWorker, { once: true });
  return { refresh, cancel, enter: () => refresh(true, true) };
}

export function locationIcon(point) {
  if (point.footbridge) return 'Footprints';
  if (point.bridge) return 'Layers';
  if (categories.building.has(point.kind)) return 'Building2';
  if (categories.road.has(point.kind)) return 'Navigation';
  return 'MapPin';
}

export function placeSearch(state, onSelect) {
  const place = document.getElementById('place');
  const menu = document.getElementById('places');
  const button = document.getElementById('dropdown');
  let results = [],
    index = 0,
    pristine = true;
  function close() {
    lookup.cancel();
    results = [];
    place.value = state.target.name;
    menu.hidden = true;
    place.setAttribute('aria-expanded', 'false');
    place.removeAttribute('aria-activedescendant');
  }
  function choose(result) {
    if (!result) return;
    onSelect(result.point, true, result.region);
    close();
    place.blur();
  }
  function highlight(i) {
    if (!results.length) {
      index = i;
      return;
    }
    index = ((i % results.length) + results.length) % results.length;
    [...menu.children].forEach((b, n) => b.setAttribute('aria-selected', n === index));
    place.setAttribute('aria-activedescendant', 'result-' + index);
    menu.children[index].scrollIntoView({ block: 'nearest' });
  }
  function display(rows, message) {
    menu.replaceChildren();
    place.removeAttribute('aria-activedescendant');
    results = rows;
    for (const [n, result] of rows.entries()) {
      const { point, region } = result;
      const b = document.createElement('button');
      b.id = 'result-' + n;
      b.setAttribute('role', 'option');
      const name = document.createElement('span'),
        desc = document.createElement('small');
      name.textContent = point.name;
      const area = point.district || point.kind;
      desc.textContent = region.id === state.region?.id ? area : region.name + ' · ' + area;
      b.append(icon(locationIcon(point)), name, desc);
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => choose(result);
      menu.append(b);
    }
    if (!rows.length) {
      const msg = document.createElement('p');
      msg.textContent = message;
      menu.append(msg);
    }
    menu.scrollTop = 0;
    highlight(index);
  }
  // Focusing the existing target opens suggestions. Typing the same name
  // deliberately must still look it up, even if it isn't the first preset.
  const edited = () => {
    pristine = false;
  };
  place.addEventListener('input', edited);
  place.addEventListener('compositionend', edited);
  const lookup = locationLookup(place, {
    parameters: () => ({
      text: pristine && place.value === state.target.name ? '' : place.value.trim(),
      region: state.region ?? regions[0],
    }),
    pending() {
      index = 0;
      menu.hidden = false;
      place.setAttribute('aria-expanded', 'true');
      display([], '正在搜索…');
    },
    display(rows, { text }) {
      display(rows, parsePoint(text) ? '坐标超出已收录的城市范围' : '未找到地点，可用地图选点或输入经纬度');
    },
    submit: () => choose(results[index]),
    fail: (message) => display([], message),
  });
  function open() {
    pristine = true;
    place.select();
    lookup.refresh();
  }
  place.onfocus = open;
  place.onclick = () => {
    if (menu.hidden) open();
  };
  place.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (menu.hidden) open();
      else highlight(index + (e.key === 'ArrowDown' ? 1 : -1));
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      lookup.enter();
    }
    if (e.key === 'Escape' || e.key === 'Tab') {
      close();
      place.blur();
    }
  };
  button.onmousedown = (e) => e.preventDefault();
  button.onclick = () => {
    if (!menu.hidden) {
      close();
      place.blur();
    } else place.focus();
  };
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.search,#places') && !menu.hidden) close();
  });
  close();
}
