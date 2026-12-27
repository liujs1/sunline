import { icon } from './icons.js';
import { labelHeight, types } from './site-overlay.js';

const $ = (id) => document.getElementById('sc-' + id);
const entries = Object.entries(types);
const kindsMarkup = () =>
  entries
    .map(
      ([kind, type]) =>
        `<button data-site="${kind}" aria-pressed="true" style="--kind:${type.color}">${icon(type.icon).outerHTML}<span>${type.short}</span><small></small></button>`,
    )
    .join('');
const n = (value) => value.toLocaleString('zh-CN');
export function createScoutView(actions) {
  const guides = document.querySelector('#planner .guides');
  const cameraTools = guides.nextElementSibling;
  const trackSwitches = document.querySelector('#map-dock .track-switches');
  const desktop = matchMedia('(min-width: 761px)');
  const card = $('card');
  const planner = document.getElementById('planner');
  function placeCard() {
    if (desktop.matches && $('panel').classList.contains('sc-group')) $('panel').append(card);
    else planner.before(card);
  }
  desktop.addEventListener('change', placeCard);
  $('panel').innerHTML = `
    <div class="sc-title"><button id="sc-back" aria-label="返回拍摄计划">${icon('ChevronLeft').outerHTML}</button>
      <div><h2>范围找机位</h2><p id="sc-subject"></p></div>
      <button id="sc-fit" title="显示整个范围" aria-label="显示整个范围">${icon('Scan').outerHTML}</button>
    </div>
    <div class="sc-body">
      <div class="sc-options">
        <div class="sc-shapes">
          <button data-shape="sector">${icon('ChartPie').outerHTML}扇区</button>
          <button data-shape="box">${icon('SquareDashed').outerHTML}框选</button>
          <button data-shape="polygon">${icon('Pentagon').outerHTML}多边形</button>
        </div>
        <div id="sc-sector">
          <div class="sc-inputs">
            <label>中心方位（从目标看）<span><input id="sc-bearing" type="number" step="0.1" min="0" max="360" inputmode="decimal">°</span></label>
            <label>夹角宽度<span><input id="sc-span" type="number" step="0.1" min="0.1" max="360" inputmode="decimal">°</span></label>
          </div>
          <div class="sc-inputs">
            <label>最近距离<span><input id="sc-near" type="number" step="0.1" min="0" inputmode="decimal">km</span></label>
            <label>最远距离<span><input id="sc-far" type="number" step="0.1" min="0.01" inputmode="decimal">km</span></label>
          </div>
          <div class="sc-shortcuts"><span id="sc-limits"></span><button id="sc-reverse">沿反向线</button><button id="sc-camera">朝机位</button></div>
        </div>
        <div id="sc-sketch" hidden><p id="sc-instruction"></p>
          <div class="sc-sketch-actions"><button id="sc-restart">重画</button><button id="sc-undo">撤销</button><button id="sc-cancel">取消</button><button id="sc-finish">完成绘制</button></div>
        </div>
        <div class="sc-row"><b>点位类型</b><button id="sc-all">全选</button></div>
        <div class="sc-toggle-group sc-kinds">${kindsMarkup()}</div>
        <label id="sc-height-label">最低楼高 <input id="sc-height" type="number" step="5" min="0" value="0" inputmode="decimal"> m</label>
      </div>
      <div id="sc-group-bar" class="sc-row" hidden>
        <button id="sc-all-results">${icon('ChevronLeft').outerHTML}全部候选</button>
        <button id="sc-zoom-group">${icon('Scan').outerHTML}<span>放大此处</span></button>
      </div>
      <div class="sc-result">
        <div class="sc-row"><b id="sc-total" aria-live="polite"></b>
          <select id="sc-sort" aria-label="机位排序">
            <option value="distance">距离从近到远</option><option value="height">高度从高到低</option>
            <option value="bearing">靠近中心线</option>
          </select>
        </div>
        <p class="sc-explain">点数字查看组内机位，点图标或列表中的机位预览轨迹。</p>
        <div id="sc-rows"></div>
      </div>
    </div>
    <div id="sc-pages"><button id="sc-prev">上一页</button><span id="sc-pagination"></span><button id="sc-next">下一页</button></div>`;
  $('filter').innerHTML = kindsMarkup();
  $('open').onclick = () => actions.toggle(true);
  $('back').onclick = actions.back;
  $('all-results').onclick = actions.leaveGroup;
  $('zoom-group').onclick = actions.zoomGroup;
  $('fit').onclick = actions.fit;
  $('undo').onclick = actions.undo;
  $('finish').onclick = actions.finish;
  $('cancel').onclick = actions.cancel;
  $('restart').onclick = actions.restart;
  $('prev').onclick = () => actions.page(-1);
  $('next').onclick = () => actions.page(1);
  $('reverse').onclick = () => actions.align('reverse');
  $('camera').onclick = () => actions.align('camera');
  $('sort').onchange = () => actions.sort($('sort').value);
  $('height').onchange = () => {
    const value = Math.max(0, $('height').valueAsNumber || 0);
    $('height').value = value;
    actions.height(value);
  };
  const fields = ['bearing', 'span', 'near', 'far'];
  for (const field of fields) {
    const el = $(field);
    el.onchange = () => actions.sector(Object.fromEntries(fields.map((key) => [key, $(key).valueAsNumber])));
    el.onkeydown = (e) => {
      if (e.key === 'Enter') el.blur();
    };
  }
  $('height').onkeydown = (e) => {
    if (e.key === 'Enter') $('height').blur();
  };
  for (const b of document.querySelectorAll('[data-shape]')) b.onclick = () => actions.shape(b.dataset.shape);
  for (const b of document.querySelectorAll('[data-site]')) b.onclick = () => actions.filter(b.dataset.site);
  $('all').onclick = () => actions.filter('all');
  $('layers').onclick = () => {
    $('quick').classList.toggle('expanded');
    $('layers').setAttribute('aria-expanded', $('quick').classList.contains('expanded'));
  };
  function setShape(shape, drawing) {
    const sector = shape.type === 'sector';
    $('sector').hidden = !sector;
    $('sketch').hidden = sector;
    const angle = $('sort').querySelector('[value="bearing"]');
    angle.disabled = !sector;
    if (!sector && !drawing && $('sort').value === 'bearing') $('sort').value = 'distance';
    $('sort').disabled = Boolean(drawing);
    for (const el of document.querySelectorAll('[data-shape]'))
      el.setAttribute('aria-pressed', el.dataset.shape === shape.type);
    if (sector) {
      for (const key of fields) $(key).value = Number(shape[key].toFixed(3));
      const boundary = (n) => (((n % 360) + 360) % 360).toFixed(1);
      $('limits').textContent =
        shape.span === 360
          ? '完整圆环'
          : boundary(shape.bearing - shape.span / 2) +
            '° – ' +
            boundary(shape.bearing + shape.span / 2) +
            '°';
      $('limits').title = '从目标看向机位，真北为 0°，顺时针计角';
    } else {
      const box = shape.type === 'box';
      const count = drawing?.count || 0;
      const active = !!drawing?.active;
      $('instruction').textContent = active
        ? box
          ? count
            ? '再点一个对角，完成框选'
            : '在地图上拖出矩形，或依次点两个对角'
          : '依次点击地图添加顶点，点起点闭合（已选 ' + count + ' 点）'
        : box
          ? '拖动角点可调整选框'
          : '已绘制 ' + shape.points.length + ' 个顶点，拖动可调整';
      $('finish').hidden = !active || box;
      $('finish').disabled = count < 3;
      $('undo').hidden = !active;
      $('undo').disabled = !count;
      $('cancel').hidden = !active;
    }
  }
  function setTypes(kinds) {
    const all = kinds.size === entries.length;
    $('all').textContent = all ? '清空' : '全选';
    $('height-label').hidden = !kinds.has('roof');
    for (const b of document.querySelectorAll('[data-site]')) {
      b.setAttribute('aria-pressed', kinds.has(b.dataset.site));
    }
  }
  function setAlignment(mode) {
    for (const key of ['reverse', 'camera']) $(key).setAttribute('aria-pressed', mode === key);
  }
  function setActive(active) {
    if (active) trackSwitches.append(guides);
    else cameraTools.before(guides);
  }
  function showDirections(plan) {
    const { shot } = plan;
    $('subject').textContent = [plan.target.name, plan.region.name, plan.date, shot.time].join(' · ');
    document.getElementById('azimuth').textContent = shot.azimuth.toFixed(1) + '°';
    document.getElementById('back').textContent = shot.reverse.toFixed(1) + '°';
  }
  function setGroup(open) {
    $('panel').classList.toggle('sc-group', open);
    placeCard();
    $('group-bar').hidden = !open;
    $('back').setAttribute('aria-label', open ? '返回全部候选' : '返回拍摄计划');
    $('panel').querySelector('.sc-body').scrollTop = 0;
  }
  function viewActions(siteMoved, groupMoved) {
    $('locate').hidden = $('view-line').hidden = siteMoved;
    $('restore-view').hidden = !siteMoved;
    $('zoom-group').querySelector('span').textContent = groupMoved ? '还原缩放' : '放大此处';
  }
  function showRows(rows, total, offset) {
    $('total').textContent = ($('group-bar').hidden ? '' : '本组 · ') + n(total) + ' 个候选点';
    const list = $('rows');
    list.replaceChildren();
    for (const p of rows) {
      const t = types[p.kind];
      const b = document.createElement('button');
      b.className = 'sc-result-row';
      b.style.setProperty('--kind', t.color);
      const text = document.createElement('span');
      const name = document.createElement('strong');
      const meta = document.createElement('small');
      name.textContent = p.name;
      meta.textContent = t.short + ' · ' + labelHeight(p) + ' · ' + p.bearing.toFixed(1) + '°';
      const distance = document.createElement('span');
      distance.textContent =
        p.distance < 1 ? Math.round(p.distance * 1000) + ' m' : p.distance.toFixed(2) + ' km';
      text.append(name, meta);
      b.append(icon(t.icon), text, distance);
      b.title = p.name + ' · ' + p.lat.toFixed(6) + ', ' + p.lng.toFixed(6);
      b.dataset.id = p.id;
      b.setAttribute('aria-pressed', 'false');
      b.onclick = () => actions.choose(p);
      list.append(b);
    }
    list.scrollTop = 0;
    $('pages').hidden = total <= 30;
    $('prev').disabled = offset <= 0;
    $('next').disabled = offset + rows.length >= total;
    $('pagination').textContent = 1 + Math.floor(offset / 30) + ' / ' + n(Math.ceil(total / 30));
  }
  function selectRow(site) {
    for (const row of $('rows').children) {
      const selected = row.dataset.id === site?.id;
      row.setAttribute('aria-pressed', selected);
      if (selected && desktop.matches) row.scrollIntoView({ block: 'nearest' });
    }
  }
  function showSummary(data) {
    const { total, rows, counts } = data;
    for (const b of $('panel').querySelectorAll('[data-site]')) {
      b.querySelector('small').textContent =
        b.getAttribute('aria-pressed') === 'true' ? n(counts[b.dataset.site]) : '';
    }
    showRows(rows, total, 0);
    if (!total) $('rows').textContent = '未找到点位，请更改选区、类型或楼高。';
  }
  function message(text) {
    $('total').textContent = text;
    if ($('group-bar').hidden) {
      for (const count of $('panel').querySelectorAll('[data-site] small')) count.textContent = '';
    }
    $('pages').hidden = true;
    $('rows').replaceChildren();
  }
  return {
    setShape,
    setTypes,
    setAlignment,
    setActive,
    setGroup,
    viewActions,
    showDirections,
    showRows,
    showSummary,
    selectRow,
    message,
  };
}
