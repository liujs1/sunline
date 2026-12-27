import { createCityRenderer } from './city-renderer.js';
import { heightBands } from './city-drawing.js';
import { icon } from './icons.js';
import './terrain-plane.css';

export function createTerrainPlane({ map, state, frame, center, onPick, onDraw, onChange, notify }) {
  const canvas = document.createElement('canvas');
  canvas.id = 'terrain-plane';
  canvas.hidden = true;
  canvas.setAttribute('aria-label', '立体地形，拖动平移，滚轮缩放，按住 Shift 拖动旋转或倾斜');
  map.getContainer().after(canvas);

  const controls = document.getElementById('terrain-controls');
  const anchor = document.createElement('div');
  anchor.className = 'tp-anchor';
  controls.append(anchor);
  anchor.innerHTML = `
    <button id="tp-expand" aria-expanded="false" aria-controls="tp-panel" aria-label="地形视角">视角</button>
    <div id="tp-panel">
      <div class="tp-actions">
        <button id="tp-mode" aria-pressed="false"></button>
        <button id="tp-north" title="正北朝上，垂直俯视">正北俯视</button>
      </div>
      <label class="tp-range">倾角
        <input id="tp-pitch" aria-label="地形倾角" type="range" min="0" max="75" step="1" value="0">
        <output for="tp-pitch" id="tp-tilt">0°</output>
      </label>
      <div id="tp-detail">
        <label class="tp-range">旋转
          <input id="tp-bearing" aria-label="地形旋转" type="range" min="0" max="359" step="1" value="0">
          <output for="tp-bearing" id="tp-angle">0°</output>
        </label>
        <label class="tp-colors">
          <input id="tp-colors" type="checkbox" checked>楼高分级 <span>米</span>
        </label>
        <div id="tp-legend" aria-label="楼高色带"></div>
      </div>
    </div>`;
  const $ = (name) => controls.querySelector('#tp-' + name);
  $('expand').prepend(icon('Box'));
  $('north').prepend(icon('RotateCcw'));
  for (const [i, [start, color]] of heightBands.entries()) {
    const next = heightBands[i + 1]?.[0];
    const band = document.createElement('span');
    band.style.setProperty('--band', color);
    band.textContent = String(start) + (next ? '' : '+');
    band.title = next ? start + ' 至不足 ' + next + ' 米' : start + ' 米及以上';
    $('legend').append(band);
  }

  let renderer = null;
  let activeRegion, markerKey;
  const mobile = matchMedia('(max-width: 760px)');

  function expand(open) {
    $('expand').setAttribute('aria-expanded', open);
    if (!open) return;
    const box = anchor.getBoundingClientRect();
    const left = Math.max(8, Math.min(box.left, window.innerWidth - 224));
    $('panel').style.setProperty('--tp-left', left - box.left + 'px');
    $('panel').style.setProperty('--tp-space', Math.max(105, window.innerHeight - box.bottom - 15) + 'px');
  }

  function reflect(view) {
    const active = Boolean(view);
    const mode = $('mode');
    if (!mode.childElementCount || mode.getAttribute('aria-pressed') !== String(active)) {
      mode.setAttribute('aria-pressed', active);
      mode.replaceChildren(icon(active ? 'Map' : 'Box'), active ? '返回平面' : '立体地形');
      $('north').disabled = !active;
      $('detail').hidden = !active;
    }
    const pitch = Math.round(view?.pitch ?? 0);
    const bearing = Math.round(view?.bearing ?? 0) % 360;
    $('pitch').value = pitch;
    $('bearing').value = bearing;
    $('tilt').value = pitch + '°';
    $('angle').value = bearing + '°';
    if (active) $('colors').checked = view.heightColors;
    $('legend').hidden = !$('colors').checked;
  }

  function markers() {
    // The guide overlay owns the camera and its sky disk. Moving a camera
    // or changing the time shouldn't repaint every building and road.
    const target = Number.isFinite(state.freeBearing) ? null : state.target;
    const key = [target?.lat, target?.lng, target?.name, target?.height, target?.bridgeHeight].join('/');
    if (key === markerKey) return;
    markerKey = key;
    renderer.setMarkers({ target });
  }

  function activate(initial) {
    const { offset } = frame();
    const size = map.getSize();
    const point =
      initial.center ?? map.containerPointToLatLng([size.x / 2 + offset.x, size.y / 2 + offset.y]);
    activeRegion = state.region.id;
    let warned = false;
    canvas.hidden = false;
    const instance = createCityRenderer(canvas, {
      region: state.region,
      center: point,
      onPick(selection) {
        if (renderer === instance) onPick?.(selection);
      },
      onChange(view) {
        if (renderer !== instance) return;
        reflect(view);
        onChange?.(view);
      },
      onDraw(event) {
        if (renderer === instance) onDraw?.(event);
      },
      onError() {
        if (renderer !== instance || warned) return;
        warned = true;
        notify?.('部分立体地形数据加载失败，请移动地图或重新开启立体地形。');
      },
    });
    renderer = instance;
    markers();
    instance.setView({
      zoom: initial.zoom ?? map.getZoom(),
      bearing: initial.bearing ?? 0,
      pitch: initial.pitch ?? 45,
      terrain: true,
      heightColors: $('colors').checked,
      offsetX: offset.x,
      offsetY: offset.y,
    });
    // The host may collapse the timeline in response to the first onChange.
    // Re-read the usable map area once after that layout has settled.
    requestAnimationFrame(() => {
      if (renderer === instance) update();
    });
  }

  function start() {
    if (state.terrain && !renderer) activate({});
    return renderer;
  }

  function detach() {
    renderer.destroy();
    renderer = null;
    markerKey = undefined;
  }

  function stop() {
    if (!renderer) return;
    const view = renderer.getView();
    detach();
    canvas.hidden = true;
    canvas.width = canvas.height = 1;
    reflect(null);
    onChange?.(null);
    if (activeRegion === state.region.id) {
      const snap = map.options.zoomSnap;
      const leafZoom = snap ? Math.round(view.zoom / snap) * snap : view.zoom;
      const zoom = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), leafZoom));
      center(view.center, zoom);
    }
  }

  function update() {
    controls.hidden = !state.terrain;
    if (!state.terrain) {
      expand(false);
      stop();
      return;
    }
    if (!renderer) return;
    if (state.region.id !== activeRegion) {
      const { pitch, bearing } = renderer.getView();
      detach();
      activate({ center: state.target, pitch, bearing });
      return;
    }
    markers();
    // setView calls onChange synchronously. Only write a new projection
    // origin when a panel actually moved, including after a mobile resize.
    const view = renderer.getView();
    const { offset } = frame();
    if (view.offsetX !== offset.x || view.offsetY !== offset.y) {
      renderer.setView({ offsetX: offset.x, offsetY: offset.y });
    }
  }

  $('expand').onclick = () => expand($('expand').getAttribute('aria-expanded') !== 'true');
  $('mode').onclick = () => (renderer ? stop() : start());
  $('north').onclick = () => renderer?.setView({ pitch: 0, bearing: 0 });
  $('pitch').oninput = (event) => {
    const pitch = event.target.valueAsNumber;
    if (renderer) renderer.setView({ pitch }, true);
    else if (state.terrain && pitch > 0) activate({ pitch });
  };
  $('bearing').oninput = (event) => renderer?.setView({ bearing: event.target.valueAsNumber }, true);
  $('colors').onchange = (event) => renderer?.setView({ heightColors: event.target.checked });
  document.addEventListener('pointerdown', (event) => {
    if (mobile.matches && !controls.contains(event.target)) expand(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && mobile.matches) expand(false);
  });
  window.addEventListener('resize', () => {
    if (!mobile.matches) expand(false);
    else if ($('expand').getAttribute('aria-expanded') === 'true') expand(true);
    if (renderer) requestAnimationFrame(update);
  });
  reflect(null);
  update();
  return {
    start,
    stop,
    update,
    get renderer() {
      return renderer;
    },
  };
}
