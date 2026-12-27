import L from 'leaflet';
import { createCandidateClient } from './candidate-client.js';
import { createScopeEditor } from './scope-editor.js';
import { createFootprints } from './site-footprints.js';
import { createTerrainPlane } from './terrain-plane.js';
import { createTerrainGuides } from './terrain-guides.js';
import { createFreeDirection } from './free-direction.js';
import { filterCandidates, shapePolygon } from './candidate-geometry.js';
import { createSiteOverlay, siteFromHit, types, labelHeight } from './site-overlay.js';
import { createScoutView } from './scout-view.js';
import { measure } from './geo.js';
import { calcShot, wrap, wrapDelta } from './planning.js';
import './scout.css';

const $ = (name) => document.getElementById('sc-' + name);
const mobile = () => matchMedia('(max-width:760px)').matches;
const stationHeight = (p) => (p.kind === 'mountain' ? 0 : Number((p.height || 0).toFixed(1)));
const pointOf = ({ lat, lng }) => ({ lat, lng });
const all = Object.keys(types);
const preset = (state) => ({
  type: 'sector',
  bearing: wrap(state.shot.reverse),
  span: 35,
  near: 0.2,
  far: Math.max(6, Math.ceil(state.distance * 1.3)),
});

export function createScout(state, base, actions) {
  const { map, frame, center } = base;
  const main = document.querySelector('main');
  const client = createCandidateClient();
  const outlines = createFootprints(map);
  let active = false,
    regionId,
    focusId,
    queryId = 0,
    rangePage,
    group,
    previousView,
    previewPlan,
    selection;
  let shape = null,
    draft = null,
    sort = 'distance',
    height = 0,
    sector = preset(state);
  let alignment = 'reverse';
  let kinds = new Set(all),
    plane,
    editor,
    ui;
  let queued,
    viewportTimer,
    viewVersion = 0,
    currentMode,
    maxHeight = 0;
  const renderer = () => plane?.renderer;
  const project = (p, h = 0) => renderer()?.screenPoint(p, h) ?? map.latLngToContainerPoint(p);
  const unproject = (x, y) => renderer()?.geoPoint(x, y) ?? pointOf(map.containerPointToLatLng([x, y]));
  const layer = createSiteOverlay($('layer'), project, state);
  const guides = createTerrainGuides($('guides'), (x, y, held, bypass) => {
    hideSite();
    return base.dragCamera(unproject(x, y), held, bypass, project);
  });
  const direction = createFreeDirection({
    container: document.getElementById('free-direction'),
    project,
    unproject,
    onBearing: actions.turnCamera,
  });
  const flatView = {
    screenPoint: (p) => map.latLngToContainerPoint(p),
    getView: () => ({ bearing: 0, pitch: 0 }),
  };
  const zoom = () => renderer()?.getView().zoom ?? map.getZoom();

  function changeView(point, level) {
    if (renderer()) renderer().setView({ center: point, zoom: level });
    else center(point, Math.min(20, level));
  }
  function captureView() {
    if (!renderer()) return { center: map.getCenter(), zoom: map.getZoom() };
    const { center, zoom, bearing, pitch } = renderer().getView();
    return { center, zoom, bearing, pitch };
  }
  function restoreView(saved) {
    if (renderer()) renderer().setView(saved);
    else map.setView(saved.center, saved.zoom, { animate: false });
  }
  function updateViewActions() {
    ui.viewActions(Boolean(previousView), Boolean(group?.previousView));
  }
  function restoreSiteView() {
    if (!previousView) return;
    restoreView(previousView);
    previousView = null;
    updateViewActions();
  }
  function viewSite(showLine) {
    if (!selection) return;
    previousView ??= captureView();
    updateViewActions();
    if (showLine) fitPoints([selection, state.target], false, renderer() ? 16 : 19);
    else centerSite(selection);
  }
  function centerSite(site, level = Math.max(zoom(), 16)) {
    if (!renderer()) return changeView(site, Math.max(zoom(), 16.5));
    plane.update();
    changeView(site, level);
    // At street zoom a projected roof can be an entire screen above its base.
    if (site.height) {
      const roof = project(site, site.height);
      changeView(unproject(roof.x, roof.y), zoom());
    }
  }
  function fitPoints(points, keepZoom = false, maxZoom = 22) {
    if (!points.length) return;
    const area = frame();
    const bounds = L.latLngBounds(points);
    const size = map.getSize();
    const cardSpace =
      active && !group && selection && !mobile() ? $('card').getBoundingClientRect().height + 28 : 0;
    const padding = L.point(
      size.x - Math.max(100, area.width - (active ? (mobile() ? 110 : 310) : 125)),
      size.y - Math.max(90, area.height - cardSpace - (active ? (mobile() ? 142 : 218) : 105)),
    );
    let level = map.getBoundsZoom(bounds, false, padding);
    const view = renderer()?.getView();
    if (view) {
      // A rotated rectangle may be wider than its geographic bounding box.
      const delta = map.project(bounds.getNorthEast(), 13).subtract(map.project(bounds.getSouthWest(), 13));
      const radians = (view.bearing * Math.PI) / 180;
      const cos = Math.abs(Math.cos(radians)),
        sin = Math.abs(Math.sin(radians));
      const width = Math.abs(delta.x) * cos + Math.abs(delta.y) * sin;
      const height =
        (Math.abs(delta.y) * cos + Math.abs(delta.x) * sin) * Math.cos((view.pitch * Math.PI) / 180);
      const scale = Math.min(
        (size.x - padding.x) / Math.max(1, width),
        (size.y - padding.y) / Math.max(1, height),
      );
      level = 13 + Math.log2(scale);
    }
    if (keepZoom) level = Math.max(zoom() + 1, level);
    changeView(bounds.getCenter(), Math.min(maxZoom, level));
    if (cardSpace) {
      const mid = project(bounds.getCenter());
      changeView(unproject(mid.x, mid.y + cardSpace / 2), zoom());
    }
  }
  function fit() {
    if (!shape) return;
    const points = shapePolygon(shape, state.target);
    if (shape.type === 'sector') points.push(state.target, (previewPlan ?? state).shot.camera);
    fitPoints(points);
  }
  function focus() {
    if (active) return fit();
    if (!renderer()) return base.fit();
    if (Number.isFinite(state.freeBearing)) {
      const point = { ...state.shot.camera, height: state.mount?.eye ?? 0 };
      return centerSite(point, zoom());
    }
    fitPoints([state.target, state.shot.camera], false, 16);
  }
  function redraw() {
    cancelAnimationFrame(queued);
    queued = requestAnimationFrame(() => {
      if (!editor?.drawing) layer.draw();
      if (active) editor?.draw();
      if (active || renderer()) {
        guides.draw(renderer() ?? flatView, { ...(previewPlan ?? state), scouting: active });
      } else guides.clear();
      if (Number.isFinite(state.freeBearing)) {
        direction.draw({ ...state.shot.camera, height: state.mount?.eye ?? 0 }, state.freeBearing);
      } else direction.clear();
    });
  }
  function drawOptions() {
    return { zoom: zoom(), focused: active, tilted: !!renderer() };
  }
  function clearPoints() {
    viewVersion++;
    clearTimeout(viewportTimer);
    layer.set([], drawOptions());
  }
  function changed() {
    redraw();
    clearTimeout(viewportTimer);
    if (!editor?.drawing) viewportTimer = setTimeout(refreshViewport, 85);
  }
  async function refreshViewport() {
    if (editor?.drawing || !kinds.size) return;
    const id = ++viewVersion;
    const { x: w, y: h } = map.getSize();
    const view = renderer()?.getView();
    const pad = view ? 120 : 24;
    // At high tilt a rooftop can be visible while its base is far below
    // the screen. Expand only the near edge by the maximum vertical shift.
    const rise = view ? project(view.center).y - project(view.center, maxHeight).y : 0;
    const bottom = h + pad + rise;
    const corners = [
      [-pad, -pad],
      [w + pad, -pad],
      [-pad, bottom],
      [w + pad, bottom],
    ].map(([x, y]) => unproject(x, y));
    const b = L.latLngBounds(corners);
    const bounds = [
      [b.getSouth(), b.getWest()],
      [b.getNorth(), b.getEast()],
    ];
    try {
      const rows = await client.viewport({
        bounds,
        zoom: zoom(),
        detailed: active,
        limit: active ? (mobile() ? 360 : 1200) : zoom() >= 16.25 ? 900 : mobile() ? 30 : 74,
      });
      if (id !== viewVersion || editor.drawing) return;
      layer.set(rows, drawOptions());
    } catch (e) {
      if (e.name !== 'AbortError' && id === viewVersion) actions.notify(e.message);
    }
  }
  function updatePreview() {
    previewPlan = null;
    if (active && selection) {
      const camera = pointOf(selection);
      const distance = measure(state.target, camera).distance;
      const eye = Number($('surface').value) + Number($('eye').value);
      const plan = { ...state, camera, distance, mount: { eye }, preview: true };
      previewPlan = { ...plan, shot: calcShot(plan) };
    }
    ui.showDirections(previewPlan ?? state);
    redraw();
  }
  function hideSite() {
    if (!selection) return;
    selection = null;
    previousView = null;
    updateViewActions();
    $('card').hidden = true;
    main.classList.remove('sc-selected');
    ui?.selectRow(null);
    layer.select(group?.site);
    updatePreview();
    if (mobile()) frame();
  }
  function closeSite() {
    restoreSiteView();
    hideSite();
  }
  function leaveGroup() {
    if (!group) return;
    group = null;
    hideSite();
    layer.select(null);
    ui.setGroup(false);
    if (rangePage) ui.showRows(rangePage.rows, rangePage.total, rangePage.offset);
  }
  function zoomGroup(site) {
    hideSite();
    if (renderer()) centerSite(site, zoom() + 1.5);
    else fitPoints(site.bounds, true);
  }
  function toggleGroupZoom() {
    if (!group) return;
    closeSite();
    if (group.previousView) {
      restoreView(group.previousView);
      group.previousView = null;
    } else {
      group.previousView = captureView();
      zoomGroup(group.site);
    }
    updateViewActions();
  }
  function backToResults() {
    closeSite();
    if (group?.previousView) restoreView(group.previousView);
    leaveGroup();
  }
  async function openGroup(site) {
    hideSite();
    const current = { site, offset: 0, total: site.count };
    group = current;
    updateViewActions();
    ui.setGroup(true);
    ui.message('正在读取组内机位…');
    layer.select(site);
    try {
      const data = await client.members(site.groups ?? [site]);
      if (group !== current) return;
      current.total = data.total;
      ui.showRows(data.rows, data.total, 0);
    } catch (error) {
      if (group !== current) return;
      leaveGroup();
      if (error.name !== 'AbortError') actions.notify(error.message);
    }
  }
  function showSite(site) {
    if (site.cluster) {
      if (active) openGroup(site);
      else zoomGroup(site);
      return;
    }
    if (editor.drawing) return;
    if (state.picking === 'camera') actions.cancelPicking();
    selection = site;
    const free = Number.isFinite(state.freeBearing);
    const detail = measure(free ? state.shot.camera : state.target, site);
    const reverse = free ? state.shot : measure(site, state.target);
    const name = site.feature === 'viewpoint' ? '观景点' : types[site.kind]?.name || '地面';
    const display = site.name || name;
    $('card').style.setProperty('--kind', types[site.kind]?.color || '#486a86');
    $('place-title').textContent = display;
    $('place-kind').textContent = name;
    $('place-data').textContent = [
      labelHeight(site),
      (free ? '距当前机位 ' : '距目标 ') + detail.distance.toFixed(3) + ' km',
      '拍摄朝向 ' + reverse.bearing.toFixed(1) + '°',
    ]
      .filter(Boolean)
      .join(' · ');
    $('place-coord').textContent = site.lat.toFixed(6) + ', ' + site.lng.toFixed(6);
    $('eye').value = 1.6;
    const isGround = site.kind === 'mountain';
    $('surface').disabled = isGround;
    $('surface').value = stationHeight(site);
    $('surface-text').textContent = isGround ? '地面基准' : site.kind === 'roof' ? '楼顶高' : '桥面高';
    $('city').textContent = site.kind === 'roof' ? '选窗格 / 楼顶' : '3D 架设';
    const tooClose = !free && detail.distance < 0.01;
    $('mount').disabled = $('preview').disabled = tooClose;
    $('hint').textContent = tooClose
      ? '与目标相距不足 10 米，请选其他点位。'
      : site.roadKind === 'rail'
        ? '高架轨道，仅作位置参考。'
        : site.kind === 'mountain'
          ? '山地采样点，现场通行与视线需核实。'
          : '请核实实际高度、通行条件及遮挡。';
    $('card').hidden = false;
    main.classList.add('sc-selected');
    ui.selectRow(site);
    layer.select(site);
    if (mobile()) frame();
    setTotal();
  }
  function setTotal() {
    const height = +$('surface').value + +$('eye').value;
    $('combined').textContent = Number(height.toFixed(1)) + ' m';
    if (active) updatePreview();
  }
  function validMount() {
    return selection && $('surface').reportValidity() && $('eye').reportValidity();
  }
  function commit(preview) {
    if (!validMount()) return;
    const site = selection;
    const clearance = $('eye').valueAsNumber;
    const surface = $('surface').valueAsNumber;
    const eye = Number((surface + clearance).toFixed(2));
    const mount = {
      kind: site.kind === 'mountain' ? 'ground' : site.kind,
      name: site.name,
      label: site.name + ' · 离地 ' + eye + ' m',
      eye,
      clearance,
      surface,
      streetId: site.streetId,
      ...(site.kind === 'roof' ? { center: site.center ?? pointOf(site) } : {}),
    };
    if (actions.mount(pointOf(site), mount)) {
      hideSite();
      if (preview) actions.finder();
      else {
        if (active) toggle(false, { keepView: true });
        actions.notify('已架设 · ' + mount.label);
      }
    }
  }
  function pickMarker({ x, y }) {
    const marker = layer.at(x, y, mobile() ? 5 : 0);
    if (!marker) return false;
    showSite(marker);
    return true;
  }
  function pick(point, x, y, hit) {
    if (editor.drawing) return true;
    if (state.picking === 'target') return false;
    if (pickMarker({ x, y })) return true;
    const p = hit ? siteFromHit(hit) : outlines.pick(point);
    if (p && kinds.has(p.kind) && (!active || filterCandidates([p], shape, state.target, height).length)) {
      showSite(p);
      return true;
    }
    if (selection) {
      closeSite();
      return true;
    } else if (group) leaveGroup();
    return active;
  }
  function handle3d(hit) {
    if (!hit || editor.drawing) return;
    const p = hit.point;
    const pointer = lastPointer ?? project(p);
    if (!pick(p, pointer.x, pointer.y, hit) && (state.picking || Number.isFinite(state.freeBearing)))
      actions.place(p);
  }
  let lastPointer;
  main.addEventListener('pointermove', (event) => {
    if (!active || event.pointerType !== 'mouse' || event.buttons || editor.drawing) {
      main.classList.remove('sc-hover');
      return;
    }
    const box = main.getBoundingClientRect();
    const hit = layer.at(event.clientX - box.left, event.clientY - box.top);
    main.classList.toggle('sc-hover', Boolean(hit));
  });
  main.addEventListener(
    'pointerup',
    (e) => {
      const box = main.getBoundingClientRect();
      lastPointer = { x: e.clientX - box.left, y: e.clientY - box.top };
    },
    true,
  );

  function setDrawing(info) {
    draft = info.active ? info : null;
    main.classList.toggle('sc-drawing', info.active);
    renderer()?.enableInteractions(!info.active);
    ui.setShape(info.active ? { type: info.type } : shape, draft);
    if (info.active) {
      clearPoints();
      ui.message('绘制后显示候选点');
    }
  }
  function prepareForm() {
    if (!active) return;
    editor.setShape(shape);
    setDrawing({ active: false });
    if (shape.type !== 'sector' && sort === 'bearing') sort = 'distance';
    ui.setAlignment(alignment);
    ui.setTypes(kinds);
  }
  async function run() {
    leaveGroup();
    hideSite();
    clearPoints();
    const id = ++queryId;
    const selectedShape = active ? shape : null;
    outlines.update(state.region, [...kinds], !!renderer());
    ui.setTypes(kinds);
    if (editor.drawing) return;
    if (active) ui.message('正在筛选…');
    try {
      const data = await client.query({
        regionId: state.region.id,
        kinds: [...kinds],
        shape: selectedShape,
        target: pointOf(state.target),
        minHeight: active ? height : 0,
        sort: active ? sort : 'distance',
      });
      if (id !== queryId || editor.drawing) return;
      maxHeight = data.maxHeight;
      rangePage = { rows: data.rows, total: data.total, offset: 0 };
      if (active) ui.showSummary(data);
      refreshViewport();
    } catch (e) {
      if (id !== queryId || e.name === 'AbortError') return;
      if (active) ui.message('加载失败，请重新选择范围');
      actions.notify('机位索引加载失败，请重试');
      console.error(e);
    }
  }
  async function page(delta) {
    const id = queryId;
    const list = group ?? rangePage;
    const next = list.offset + delta * 30;
    if (next < 0 || next >= list.total) return;
    try {
      const rows = group
        ? (await client.members(group.site.groups ?? [group.site], next)).rows
        : await client.page(next, 30);
      if (id !== queryId || editor.drawing || list !== (group ?? rangePage)) return;
      list.offset = next;
      list.rows = rows;
      ui.showRows(rows, list.total, next);
      ui.selectRow(selection);
    } catch (e) {
      if (e.name !== 'AbortError') actions.notify(e.message);
    }
  }
  function followBearing() {
    if (alignment === 'reverse') return wrap(state.shot.reverse);
    if (alignment === 'camera') return measure(state.target, state.shot.camera).bearing;
    return sector.bearing;
  }
  function setShape(next, reframe = false) {
    shape = next;
    if (shape.type === 'sector') {
      // Numeric fields round to 0.001°. Editing distance or width should
      // preserve a linked direction, while a rotated sector stays manual.
      const bearing = followBearing();
      if (Math.abs(wrapDelta(shape.bearing - bearing)) > 0.00051) alignment = null;
      else shape = { ...shape, bearing };
      sector = shape;
    }
    prepareForm();
    if (reframe) fit();
    run();
  }
  function draw(type) {
    if (type === 'sector') return setShape({ ...sector, bearing: followBearing() }, true);
    hideSite();
    queryId++;
    editor.begin(type);
  }
  function toggle(open = !active, { keepView = false } = {}) {
    if (open === active) return;
    leaveGroup();
    active = open;
    actions.cancelPicking();
    base.removePin();
    hideSite();
    main.classList.toggle('scouting', active);
    $('panel').hidden = !active;
    ui.setActive(active);
    ui.showDirections(state);
    $('open').setAttribute('aria-pressed', active);
    $('quick').classList.remove('expanded');
    $('layers').setAttribute('aria-expanded', 'false');
    if (active) {
      if (!shape) {
        alignment = 'reverse';
        shape = sector = preset(state);
      } else if (shape.type === 'sector') shape = sector = { ...sector, bearing: followBearing() };
      if (!kinds.size) kinds = new Set(all);
      prepareForm();
      plane.update();
      fit();
    } else {
      guides.clear();
      editor.setShape(null);
      draft = null;
      main.classList.remove('sc-drawing', 'sc-hover');
      renderer()?.enableInteractions(true);
      plane.update();
      if (!keepView) focus();
    }
    run();
  }
  ui = createScoutView({
    toggle,
    back: () => (group ? backToResults() : toggle(false)),
    leaveGroup: backToResults,
    zoomGroup: toggleGroupZoom,
    fit,
    page,
    choose: showSite,
    shape: draw,
    undo: () => editor.undo(),
    finish: () => editor.finish(),
    cancel: () => {
      editor.cancel();
      prepareForm();
      run();
    },
    restart: () => draw(draft?.type || shape.type),
    filter: (key) => {
      if (key === 'all') kinds = kinds.size === all.length ? new Set() : new Set(all);
      else if (kinds.has(key)) kinds.delete(key);
      else kinds.add(key);
      run();
    },
    height: (value) => {
      height = value;
      run();
    },
    sort: (value) => {
      sort = value;
      run();
    },
    align: (mode) => {
      alignment = mode;
      setShape({ ...sector, bearing: followBearing() }, true);
    },
    sector: (values) => {
      const { bearing, span, near, far } = values;
      if (
        !Object.values(values).every(Number.isFinite) ||
        span < 0.1 ||
        span > 360 ||
        near < 0 ||
        far <= near ||
        far > 20004
      ) {
        actions.notify('夹角为 0.1°–360°，最远距离要大于最近距离');
        ui.setShape(shape, null);
        return;
      }
      setShape({ type: 'sector', ...values, bearing: wrap(bearing) }, true);
    },
  });
  editor = createScopeEditor({
    container: $('edit'),
    project,
    unproject,
    getTarget: () => state.target,
    onDrawing: setDrawing,
    onTap: pickMarker,
    onShape: (next) => setShape(next),
    onError: actions.notify,
  });
  plane = createTerrainPlane({
    map,
    state,
    frame,
    center,
    onPick: handle3d,
    notify: actions.notify,
    onChange: (view) => {
      main.classList.toggle('tilted', !!view);
      if (!!view !== currentMode) {
        currentMode = !!view;
        previousView = null;
        if (group) group.previousView = null;
        updateViewActions();
        if (!active) hideSite();
        outlines.update(state.region, [...kinds], !!view);
      }
      const heading = view?.bearing ?? 0;
      const compass = main.querySelector('.compass');
      const direction = heading ? '地图上方方位 ' + (Math.round(heading) % 360) + '°' : '地图上方为正北';
      main.style.setProperty('--north-rotation', -heading + 'deg');
      compass.setAttribute('aria-label', direction);
      compass.title = direction;
      changed();
    },
    onDraw: redraw,
  });
  $('eye').oninput = $('surface').oninput = setTotal;
  $('close').onclick = closeSite;
  $('view-line').onclick = () => viewSite(true);
  $('locate').onclick = () => viewSite(false);
  $('restore-view').onclick = restoreSiteView;
  $('mount').onclick = () => commit(false);
  $('preview').onclick = () => commit(true);
  $('city').onclick = () => {
    if (!validMount()) return;
    actions.city({
      ...selection,
      mountSettings: { clearance: +$('eye').value, surface: +$('surface').value },
    });
  };
  $('site-target').onclick = () => {
    if (!selection) return;
    const point = selection;
    hideSite();
    if (active) toggle(false);
    actions.target(point);
  };
  $('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText($('place-coord').textContent);
      actions.notify('已复制候选点坐标');
    } catch {
      actions.notify('请选中候选点坐标复制');
    }
  };
  main.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('#sc-quick')) {
      $('quick').classList.remove('expanded');
      $('layers').setAttribute('aria-expanded', false);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]') || e.key !== 'Escape') return;
    if (editor.drawing) {
      editor.cancel();
      prepareForm();
      run();
    } else if (selection) closeSite();
    else if (group) backToResults();
    else if (active) toggle(false);
  });
  map.on('move zoom', redraw);
  map.on('resize moveend', changed);
  const observer = new ResizeObserver(() => {
    frame();
    plane.update();
    changed();
  });
  observer.observe(main);
  observer.observe($('panel'));
  observer.observe($('card'));
  observer.observe(document.getElementById('planner'));
  function update() {
    const newFocus = [state.target.lat, state.target.lng].join();
    const cityChanged = regionId !== state.region.id;
    if (cityChanged || newFocus !== focusId) {
      focusId = newFocus;
      regionId = state.region.id;
      shape = null;
      if (active) toggle(false);
      else run();
    } else if (active && !editor.drawing && shape.type === 'sector' && alignment) {
      const bearing = followBearing();
      if (Math.abs(wrapDelta(bearing - sector.bearing)) > 0.000001) setShape({ ...sector, bearing });
    }
    plane.update();
    if (active) updatePreview();
    else redraw();
  }
  update();
  return {
    update,
    redraw,
    plane,
    pick,
    hideSite,
    toggle,
    fit,
    get active() {
      return active;
    },
    get drawing() {
      return editor.drawing;
    },
    get renderer() {
      return renderer();
    },
    getCenter: () => renderer()?.getView().center ?? base.getCenter(),
    resize() {
      if (active && !editor.drawing && !selection && !group) fit();
      return !!selection || active || !!renderer();
    },
    focus,
    overview() {
      hideSite();
      if (renderer()) fitPoints(state.region.bounds);
      else base.overview();
    },
    zoom(n) {
      if (renderer()) renderer().setView({ zoom: zoom() + n });
      else base.zoom(n);
    },
    close() {
      if (active) toggle(false);
      hideSite();
      plane.stop();
    },
  };
}
