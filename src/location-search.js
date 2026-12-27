import { icon } from './icons.js';
import { regions } from './regions.js';
import { inRegion, locationIcon, parsePoint, locationLookup } from './search.js';
import './location-search.css';

const filters = [
  ['all', '全部'],
  ['building', '地标建筑'],
  ['road', '道路'],
  ['footbridge', '人行天桥'],
  ['interchange', '立交桥'],
  ['bridge', '桥梁'],
  ['residential', '小区'],
  ['subway', '地铁站'],
];
const actions = [
  ['setTarget', '设为目标', '目标'],
  ['setCamera', '设为机位', '机位'],
  ['openCity', '3D 架设', '3D'],
];

function detail(point, region) {
  const parts = [region.name, point.district, point.kind];
  if (point.height) {
    const estimated = ['layer', 'estimate', 'levels', 'cnbh'].includes(point.heightSource);
    parts.push((point.bridge ? '桥面' : '楼高') + (estimated ? '约 ' : ' ') + point.height + ' m');
  }
  if (point.kind === '坐标') parts.push(point.lat.toFixed(5) + ', ' + point.lng.toFixed(5));
  return parts.filter(Boolean).join(' · ');
}

function resultRow(result, index, choose) {
  const { point, region } = result;
  const row = document.createElement('div');
  row.className = 'ls-row';
  row.id = 'ls-row-' + index;
  row.setAttribute('role', 'row');
  const action = (key, label) => {
    const cell = document.createElement('div');
    cell.setAttribute('role', 'gridcell');
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = key;
    button.setAttribute('aria-label', label + ' · ' + point.name);
    button.title = label + ' · ' + point.name;
    button.tabIndex = -1;
    button.onclick = () => choose(key, result);
    cell.append(button);
    row.append(cell);
    return button;
  };
  const locate = action('locate', '在地图上定位');
  const info = document.createElement('span');
  const name = document.createElement('strong');
  const meta = document.createElement('small');
  name.textContent = point.name;
  meta.textContent = detail(point, region);
  info.append(name, meta);
  locate.append(icon(locationIcon(point)), info);
  for (const [key, label, compact] of actions) {
    const button = action(key, label);
    const full = document.createElement('span');
    const short = document.createElement('span');
    full.className = 'ls-full';
    short.className = 'ls-short';
    full.textContent = label;
    short.textContent = compact;
    button.append(full, short);
  }
  return row;
}

export function openLocationSearch(state, { locate, setTarget, setCamera, openCity }) {
  if (document.getElementById('location-search')) return;
  const callbacks = { locate, setTarget, setCamera, openCity };
  const dialog = document.createElement('dialog');
  dialog.id = 'location-search';
  dialog.setAttribute('aria-labelledby', 'ls-title');
  dialog.innerHTML = `
    <header>
      <h2 id="ls-title">搜索地点</h2>
      <button id="ls-current" type="button">我的位置</button>
      <button id="ls-close" type="button" aria-label="关闭搜索"></button>
    </header>
    <div class="ls-input">
      <label class="ls-scope">
        <select id="ls-city" aria-label="搜索城市"><option value="">全部城市</option></select>
      </label>
      <input id="ls-query" type="text" autofocus autocomplete="off" spellcheck="false"
             role="combobox" aria-label="搜索地点或坐标" aria-controls="ls-results"
             aria-expanded="true" aria-autocomplete="list" aria-haspopup="grid" enterkeyhint="search"
             placeholder="建筑、道路、门牌或经纬度">
      <button id="ls-clear" type="button" aria-label="清空搜索" hidden></button>
    </div>
    <div class="ls-filters" role="group" aria-label="地点类型"></div>
    <p id="ls-notice" role="status" hidden></p>
    <div class="ls-body">
      <div id="ls-results" role="grid" aria-label="地点搜索结果"></div>
      <p id="ls-empty" role="status" hidden></p>
    </div>
    <footer>点击地点在地图上定位<span>多条结果用 ↑ ↓ 选择，再按 Enter 定位</span></footer>`;
  const $ = (id) => dialog.querySelector('#ls-' + id);
  const query = $('query'),
    city = $('city'),
    table = $('results'),
    empty = $('empty');
  const current = $('current'),
    notice = $('notice');
  $('close').append(icon('X'));
  $('clear').append(icon('X'));
  current.prepend(icon('LocateFixed'));
  city.after(icon('ChevronDown'));
  for (const region of regions) city.add(new Option(region.name + '市', region.id));
  let kind = 'all',
    version = 0,
    selected = 0,
    results = [],
    hasSelection = false;
  const tabs = dialog.querySelector('.ls-filters');
  const body = dialog.querySelector('.ls-body');

  function choose(action, result) {
    if (!result || !dialog.open) return;
    dialog.close();
    callbacks[action](result.point, result.region);
  }
  function highlight(index, scroll = true) {
    if (!results.length) {
      selected = index;
      return;
    }
    selected = ((index % results.length) + results.length) % results.length;
    for (const [i, row] of [...table.children].entries()) {
      const active = i === selected;
      row.setAttribute('aria-selected', active);
      for (const button of row.querySelectorAll('button')) button.tabIndex = active ? 0 : -1;
    }
    const row = table.children[selected];
    query.setAttribute('aria-activedescendant', row.id);
    if (scroll) row.scrollIntoView({ block: 'nearest' });
  }
  const lookup = locationLookup(query, {
    parameters() {
      const text = query.value.trim();
      const region = regions.find((r) => r.id === city.value) ?? state.region;
      const scope = city.value;
      const term =
        scope && !parsePoint(text) && !text.startsWith(region.name) ? region.name + '市' + text : text;
      return { text: term, region, kind, scope, limit: 60 };
    },
    pending() {
      version++;
      current.disabled = false;
      notice.hidden = true;
      results = [];
      selected = 0;
      hasSelection = false;
      table.replaceChildren();
      query.removeAttribute('aria-activedescendant');
      table.setAttribute('aria-busy', 'true');
      $('clear').hidden = !query.value;
      empty.textContent = '正在搜索地点…';
      empty.hidden = false;
    },
    display(rows, { text, scope }) {
      if (!dialog.open) return;
      results = scope ? rows.filter(({ region }) => region.id === scope) : rows;
      if (!results.length) {
        empty.textContent = parsePoint(text)
          ? '坐标超出当前搜索范围，可切换城市或检查经纬度。'
          : '没有找到匹配的地点，试试其他名称或切换分类。';
      }
      empty.hidden = results.length > 0;
      table.replaceChildren(...results.map((result, i) => resultRow(result, i, choose)));
      table.removeAttribute('aria-busy');
      body.scrollTop = 0;
      highlight(selected, hasSelection);
    },
    submit() {
      if (results.length === 1 || hasSelection) choose('locate', results[selected]);
      else if (results.length) {
        // The first Enter confirms the list. Do not dismiss multiple matches.
        hasSelection = true;
        highlight(0);
      }
    },
    fail(message) {
      table.removeAttribute('aria-busy');
      empty.textContent = message;
      empty.hidden = false;
    },
  });
  for (const [key, label] of filters) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.setAttribute('aria-pressed', key === kind);
    button.onclick = () => {
      kind = key;
      for (const tab of tabs.children) tab.setAttribute('aria-pressed', tab === button);
      button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      lookup.refresh();
    };
    tabs.append(button);
  }
  city.onchange = () => lookup.refresh();
  $('clear').onclick = () => {
    query.value = '';
    query.focus();
    lookup.refresh();
  };
  dialog.onkeydown = (event) => {
    if (
      event.isComposing ||
      event.keyCode === 229 ||
      (event.target !== query && !table.contains(event.target))
    )
      return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      hasSelection = true;
      highlight(selected + (event.key === 'ArrowDown' ? 1 : -1));
      if (event.target !== query && results.length) {
        const key = event.target.dataset.action;
        table.children[selected].querySelector('[data-action="' + key + '"]')?.focus();
      }
    } else if (event.key === 'Enter' && event.target === query) {
      event.preventDefault();
      lookup.enter();
    }
  };
  table.onfocusin = (event) => {
    const row = event.target.closest('.ls-row');
    if (row) highlight([...table.children].indexOf(row), false);
  };
  current.onclick = () => {
    const request = version;
    lookup.cancel();
    table.removeAttribute('aria-busy');
    if (!results.length) empty.hidden = true;
    hasSelection = false;
    current.disabled = true;
    notice.hidden = false;
    notice.textContent = '正在获取当前位置…';
    function fail(message) {
      if (!dialog.open || request !== version) return;
      current.disabled = false;
      notice.textContent = message;
    }
    if (!navigator.geolocation) return fail('当前浏览器无法定位，请输入地点或经纬度。');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (!dialog.open || request !== version) return;
        const point = { name: '我的位置', kind: '当前位置', lat: coords.latitude, lng: coords.longitude };
        const region = regions.find((item) => inRegion(point, item));
        if (!region) return fail('当前位置超出北京、上海和天津的地图覆盖范围。');
        choose('locate', { point, region });
      },
      (error) => {
        fail(
          error.code === 1
            ? '未获得定位权限，可在浏览器设置中允许定位。'
            : '暂时无法定位，请重试或输入坐标。',
        );
      },
      { enableHighAccuracy: true, maximumAge: 30000, timeout: 12000 },
    );
  };
  $('close').onclick = () => dialog.close();
  dialog.onclick = (event) => {
    if (event.target === dialog) dialog.close();
  };
  dialog.onclose = () => {
    version++;
    lookup.cancel();
    dialog.remove();
  };
  document.body.append(dialog);
  dialog.showModal();
  lookup.refresh();
}
