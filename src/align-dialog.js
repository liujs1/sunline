import { icon } from './icons.js';
import { bodyName } from './planning.js';
import { RAD } from './optics.js';
import './align-dialog.css';

const day = 86_400_000;
const weekdays = ['日', '一', '二', '三', '四', '五', '六'];

function resultRow(hit, choose) {
  const local = new Date(+hit.instant + 8 * 3600000);
  const iso = local.toISOString();
  const row = document.createElement('button');
  row.className = 'al-row';
  const error = hit.error < 0.001 ? '＜0.001°' : hit.error.toFixed(3) + '°';
  row.innerHTML = `
    <span class="al-moment">
      <span>${iso.slice(0, 10)} <small>周${weekdays[local.getUTCDay()]}</small></span>
      <time datetime="${hit.instant.toISOString()}">${iso.slice(11, 19)}</time>
    </span>
    <span>${hit.azimuth.toFixed(2)}°</span>
    <span>${hit.altitude.toFixed(2)}°</span>
    <strong>${error}</strong>`;
  row.append(icon('ChevronRight'));
  row.title = '应用这个拍摄时间';
  row.onclick = () => choose(hit);
  return row;
}

export function openAlignment(state, apply) {
  if (document.getElementById('align-dialog')) return;
  const { date, body, target, shot, region, distance } = state;
  const { camera, bearing } = shot;
  const days = Math.min(365, (Date.UTC(2101, 0, 1) - Date.parse(date)) / day);
  const end = new Date(Date.parse(date) + (days - 1) * day).toISOString().slice(0, 10);
  const dialog = document.createElement('dialog');
  dialog.id = 'align-dialog';
  dialog.setAttribute('aria-labelledby', 'al-title');
  dialog.innerHTML = `
    <header>
      <div><h2 id="al-title">找对齐日期</h2><p id="al-target"></p></div>
      <button id="al-close" aria-label="关闭" autofocus></button>
    </header>
    <form>
      <div class="al-controls">
        <label class="al-angle">目标表观高度
          <span class="al-field"><input id="al-angle" type="number" min="-90" max="90"
             step="any" value="0" inputmode="decimal" required aria-label="目标表观高度，度">°</span>
        </label>
        <button type="button" id="al-roof" aria-expanded="false" aria-controls="al-heights">估算楼顶</button>
        <button id="al-submit" type="submit">查找日期</button>
      </div>
      <div id="al-heights" hidden>
        <fieldset disabled>
          <label>目标楼高
            <span class="al-field"><input id="al-building" type="number" min="0" step="any"
              inputmode="decimal" required aria-label="目标楼高，米">m</span>
          </label>
          <label>相机离地
            <span class="al-field"><input id="al-eye" type="number" min="0.1" step="any"
              value="1.6" inputmode="decimal" required aria-label="相机离地高度，米">m</span>
          </label>
        </fieldset>
        <p id="al-source" role="status"></p>
      </div>
    </form>
    <div class="al-scope"><span></span><span>按角距从小到大</span></div>
    <section class="al-results">
      <p id="al-status" role="status"></p>
      <div id="al-table" hidden>
        <div class="al-row al-labels">
          <span>日期 · 北京时间</span><span>方位角</span><span>表观高度</span><span>角距</span>
        </div>
        <div id="al-choices"></div>
      </div>
    </section>
    <footer>点选时刻即可应用。搜索未计入楼宇和山体遮挡，可用 3D 取景核对。</footer>`;
  const $ = (id) => dialog.querySelector('#al-' + id);
  const form = dialog.querySelector('form');
  const heights = dialog.querySelector('fieldset');
  const scope = dialog.querySelector('.al-scope');
  $('target').textContent =
    `${bodyName(body)} · ${target.name} · ${distance} km · 朝向 ${bearing.toFixed(2)}°`;
  $('close').append(icon('X'));
  $('roof').prepend(icon('Building2'));
  scope.firstElementChild.textContent = date + ' 至 ' + end;
  if (body !== 'sun' && body !== 'moon') {
    dialog.querySelector('footer').prepend('仅在太阳低于 −12° 时查找。');
  }

  let worker;
  let roof;
  let loadingRoof = false;
  function stop() {
    worker?.terminate();
    worker = null;
    $('submit').textContent = '查找日期';
  }

  function message(text) {
    $('choices').replaceChildren();
    $('table').hidden = true;
    $('status').hidden = false;
    $('status').textContent = text;
    scope.lastElementChild.hidden = true;
  }

  function choose(hit) {
    dialog.close();
    apply({ ...hit, eye: heights.disabled ? undefined : $('eye').valueAsNumber });
  }

  function search() {
    if (!dialog.open || !form.reportValidity()) return;
    stop();
    message('正在计算每天最接近目标的时刻…');
    const failed = (event) => {
      if (event && event.currentTarget !== worker) return;
      stop();
      message('计算中断，请重新查找。');
    };
    try {
      worker = new Worker(new URL('./alignment-worker.js', import.meta.url), { type: 'module' });
      worker.onerror = failed;
      worker.onmessageerror = failed;
      worker.onmessage = ({ currentTarget, data }) => {
        if (currentTarget !== worker || !dialog.open) return;
        stop();
        if (data.error) return message(data.error);
        if (!data.results.length) return message('这段时间内没有可用时刻，请更换天体或拍摄日期。');
        $('choices').replaceChildren(...data.results.map((hit) => resultRow(hit, choose)));
        $('status').hidden = true;
        $('table').hidden = false;
        const closest = data.results[0].error;
        scope.lastElementChild.textContent =
          closest > 1 ? `最小角距 ${closest.toFixed(2)}°` : '按角距从小到大';
        scope.lastElementChild.hidden = false;
        dialog.querySelector('.al-results').scrollTop = 0;
      };
      worker.postMessage({ camera, target, date, body, days, altitude: $('angle').valueAsNumber });
      $('submit').textContent = '取消计算';
    } catch {
      failed();
    }
  }

  function updateAngle() {
    const height = $('building').valueAsNumber;
    const eye = $('eye').valueAsNumber;
    if (!roof || !Number.isFinite(height) || !Number.isFinite(eye)) return;
    $('angle').value = (Math.atan2(roof.base + height - eye, roof.range) / RAD).toFixed(3);
  }

  function showRoof(open) {
    $('heights').hidden = !open;
    $('roof').setAttribute('aria-expanded', String(open));
    heights.disabled = !open || !roof;
    $('submit').disabled = open && loadingRoof;
  }

  $('roof').onclick = async () => {
    if (!$('heights').hidden) {
      showRoof(false);
      if (loadingRoof) search();
      return;
    }
    showRoof(true);
    if (roof) {
      updateAngle();
      search();
      return;
    }
    if (loadingRoof) return;
    loadingRoof = true;
    stop();
    message('正在读取楼高和地形…');
    $('source').textContent = '';
    $('submit').disabled = true;
    try {
      // Use the viewfinder's footprint matching and curvature-corrected ground
      // levels, then discard all geometry before running the annual search.
      const { loadScene } = await import('./scene.js');
      const { base, range, subject } = await loadScene({ target, shot, region });
      if (!dialog.open || $('heights').hidden) return;
      roof = { base, range };
      heights.disabled = false;
      $('building').value = subject ? Number(subject.height.toFixed(1)) : '';
      $('eye').value = state.frame?.eye ?? state.mount?.eye ?? ((subject?.height ?? 0) > 150 ? 60 : 1.6);
      if (!subject) {
        $('source').textContent = '此处缺少楼高，请输入目标建筑的离地高度。';
        message('输入楼高后即可按楼顶位置查找日期。');
        $('building').focus();
        return;
      }
      const estimated = ['cnbh', 'cmab', 'model', 'inferred', 'estimate', 'levels'].includes(subject.source);
      $('source').textContent =
        (estimated ? '楼高为估算值' : '楼高来自建筑资料') + '，已计入地形高差和地球曲率。';
      updateAngle();
      search();
    } catch (error) {
      if (!dialog.open || $('heights').hidden) return;
      $('source').textContent = error.message + ' 可直接输入目标表观高度。';
      message('请按目标表观高度查找日期。');
    } finally {
      loadingRoof = false;
      $('submit').disabled = false;
    }
  };
  form.oninput = (event) => {
    if (event.target === $('angle')) showRoof(false);
    else updateAngle();
    stop();
    message('点击「查找日期」按新的高度重新计算。');
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (worker) {
      stop();
      message('已取消计算，点击「查找日期」可重试。');
    } else {
      search();
    }
  };
  $('close').onclick = () => dialog.close();
  dialog.onclick = (event) => {
    if (event.target === dialog) dialog.close();
  };
  dialog.onclose = () => {
    stop();
    dialog.remove();
  };
  document.body.append(dialog);
  dialog.showModal();
  search();
}
