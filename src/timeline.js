import { clock, minuteOf, atMinute, eventsFor, skyAt, bodyName } from './planning.js';
import { moonPhase } from './astronomy.js';
import { apparentAltitude } from './optics.js';
import { icon } from './icons.js';

const $ = (id) => document.getElementById(id);
export const eventLabels = (body) =>
  body === 'sun'
    ? ['日出', '正午', '日落']
    : body === 'moon'
      ? ['月出', '中天', '月落']
      : ['升起', '中天', '落下'];
const keys = ['rise', 'transit', 'set'];
const timeLabel = (m) =>
  String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
export const isDeep = (body) => body !== 'sun' && body !== 'moon';

const tracks = new Map();

/** Shared map/chart samples in degrees, from China midnight to the next
 * midnight inclusive. Both altitude and solar altitude (daylight) are geometric. */
export function dailyTrack(id, dateISO, point) {
  const key = [id, dateISO, point.lat, point.lng].join();
  if (tracks.has(key)) return tracks.get(key);
  const start = +atMinute(dateISO, 0);
  const sun = id === 'sun' ? null : dailyTrack('sun', dateISO, point);
  const samples = [];
  for (let minute = 0; minute <= 1440; minute += 5) {
    const instant = new Date(start + minute * 60_000);
    const { azimuth, altitude } = skyAt(id, instant, point);
    const daylight = sun ? sun[samples.length].altitude : altitude;
    samples.push({ azimuth, altitude, minute, daylight });
  }
  tracks.set(key, samples);
  if (tracks.size > 9) tracks.delete(tracks.keys().next().value);
  return samples;
}

export function bestMinute(body, date, point) {
  let best;
  for (const sample of dailyTrack(body, date, point)) {
    if (sample.minute === 1440 || sample.daylight > -12) continue;
    if (!best || sample.altitude > best.altitude) best = sample;
  }
  return best?.minute ?? 1320;
}

function visibleBodies({ body, sunTrack = true, moonTrack = false }) {
  const ids = [];
  if (sunTrack) ids.push('sun');
  if (moonTrack) ids.push('moon');
  if (isDeep(body)) ids.push(body);
  // Keep the selected track on top where two paths cross.
  if (body === 'sun') ids.reverse();
  return ids;
}

const colorFor = (body) => (body === 'sun' ? '#f57a22' : body === 'moon' ? '#5d77d3' : '#8c60d5');
const heightFraction = (angle) => 0.5 - angle / 198;

function chart(canvas, state) {
  const { width: w, height: h } = canvas.getBoundingClientRect();
  if (w < 1 || h < 1) return;
  const { date, shot } = state;
  const samples = dailyTrack('sun', date, shot.camera);
  const ctx = canvas.getContext('2d');
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = w * ratio;
  canvas.height = h * ratio;
  ctx.scale(ratio, ratio);
  const y = (angle) => h * heightFraction(angle);
  const sky = ctx.createLinearGradient(0, 0, w, 0);
  samples.forEach((sample, i) => {
    const a = sample.daylight;
    sky.addColorStop(
      i / (samples.length - 1),
      a < -18 ? '#e8ecf8' : a < -6 ? '#ede9f4' : a < 0 ? '#fae9dd' : '#fff9ef',
    );
  });
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#8190a72a';
  ctx.beginPath();
  for (let i = 0; i <= 24; i++) {
    const xx = (w * i) / 24;
    ctx.moveTo(xx, i % 4 ? y(0) - 3 : 0);
    ctx.lineTo(xx, i % 4 ? y(0) + 3 : h);
  }
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(0, y(0));
  ctx.lineTo(w, y(0));
  ctx.strokeStyle = '#8592a066';
  ctx.stroke();
  for (const id of visibleBodies(state)) {
    drawTrack(ctx, w, h, y, dailyTrack(id, date, shot.camera), colorFor(id));
  }
}

function drawTrack(ctx, w, h, y, samples, color) {
  const line = new Path2D();
  samples.forEach(({ altitude, minute }) => line.lineTo((minute / 1440) * w, y(altitude)));
  const fill = new Path2D(line);
  fill.lineTo(w, y(0));
  fill.lineTo(0, y(0));
  fill.closePath();
  ctx.lineWidth = 2;
  ctx.strokeStyle = color;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, y(0) + 1);
  ctx.clip();
  ctx.fillStyle = color + '26';
  ctx.fill(fill);
  ctx.stroke(line);
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, y(0) + 1, w, h);
  ctx.clip();
  ctx.strokeStyle = color + 'a0';
  ctx.setLineDash([4, 4]);
  ctx.stroke(line);
  ctx.restore();
}
export function mountTimeline(state, apply) {
  let lastKey = '',
    lastLayers = '',
    timer,
    playing,
    raf;
  const panel = $('timeline');
  const hand = panel.querySelector('.curve-hand');
  hand.setAttribute('aria-hidden', 'true');
  if (matchMedia('(max-width:760px)').matches) {
    panel.classList.add('folded');
    $('chart-toggle').setAttribute('aria-expanded', 'false');
  }
  function stop() {
    clearInterval(playing);
    playing = undefined;
    $('play-day').replaceChildren(icon('Play'));
    $('play-day').setAttribute('aria-label', '播放全天轨迹');
  }
  function choose(event, minutes) {
    stop();
    apply(event, minutes);
  }
  $('day-clock').onchange = (e) => {
    if (e.target.value) choose('manual', Math.floor(e.target.valueAsNumber / 60000));
  };
  $('scrub').oninput = (e) => {
    const minute = e.target.valueAsNumber;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => choose('manual', minute));
  };
  $('play-day').onclick = () => {
    if (playing) return stop();
    $('play-day').replaceChildren(icon('Pause'));
    $('play-day').setAttribute('aria-label', '暂停播放');
    let minute = minuteOf(state.date, state.shot.instant);
    playing = setInterval(() => {
      minute = (minute + 4) % 1440;
      apply('manual', minute);
    }, 135);
  };
  for (const key of keys) $('evt-' + key).onclick = () => choose(key, state.minutes);
  $('best-time').onclick = () => choose('manual', bestMinute(state.body, state.date, state.shot.camera));
  $('chart-toggle').onclick = () => {
    const hidden = panel.classList.toggle('folded');
    $('chart-toggle').setAttribute('aria-expanded', !hidden);
    if (!hidden) {
      lastKey = '';
      update();
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
  });
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (playing && !e.target.closest('#play-day')) stop();
    },
    true,
  );
  function redraw() {
    const { shot, date, body } = state;
    chart($('curve'), state);
    const events = eventsFor(body, date, shot.camera);
    if (
      isDeep(body) &&
      !dailyTrack(body, date, shot.camera).some((s) => s.daylight < -12 && s.altitude > 0)
    ) {
      $('sky-state').textContent = '本夜目标未升至地平线上方';
      $('sky-state').hidden = false;
    }
    const labels = eventLabels(body);
    keys.forEach((k, i) => {
      const b = $('evt-' + k);
      b.disabled = !events[k];
      b.title = events[k] ? labels[i] + ' ' + clock(events[k]) : '当天无' + labels[i];
      b.textContent = labels[i] + ' ' + (events[k] ? clock(events[k]) : '—');
    });
  }
  function update() {
    const { shot, date, event, body } = state;
    const ids = visibleBodies(state);
    const layers = [body, ...ids].join();
    if (layers !== lastLayers) {
      hand.replaceChildren(
        ...ids.map((id) => {
          const marker = document.createElement('i');
          marker.dataset.track = id;
          marker.style.backgroundColor = colorFor(id);
          return marker;
        }),
      );
      hand.style.backgroundColor = ids.length ? colorFor(ids.at(-1)) : '#68788e';
      $('curve').setAttribute(
        'aria-label',
        ids.length ? ids.map(bodyName).join('、') + '全天高度' : '昼夜变化',
      );
    }
    const minute = minuteOf(date, shot.instant);
    const name = bodyName(body);
    const isEvent = !shot.fallback && event !== 'manual';
    const active = isEvent ? eventLabels(body)[keys.indexOf(event)] : name;
    const altitude = apparentAltitude(shot.altitude);
    const phase = body === 'moon' ? moonPhase(shot.instant) : null;
    const dark = skyAt('sun', shot.instant, shot.camera).altitude;
    const condition = phase
      ? phase.name + ' · 照亮 ' + Math.round(phase.fraction * 100) + '%'
      : isDeep(body)
        ? dark > -12
          ? '天光较亮'
          : dark < -18
            ? '天文夜'
            : '暮光'
        : '';
    $('body-title').textContent = isDeep(body) ? name : active + (isEvent ? '时间' : '时刻');
    $('sky-detail').textContent = '高度 ' + altitude.toFixed(1) + '°' + (condition ? '　' + condition : '');
    $('guide-title').textContent = isDeep(body) ? '目标方位' : active + '方位';
    $('showSun').setAttribute('aria-label', name + '方向线');
    $('sky-state').textContent = shot.fallback
      ? '当日无此事件，显示自定时刻'
      : !isEvent && altitude < -0.3
        ? '位于地平线下'
        : '';
    $('sky-state').hidden = !$('sky-state').textContent;
    $('day-clock').value = timeLabel(minute);
    $('scrub').value = minute;
    const readings = [timeLabel(minute)];
    for (const marker of hand.children) {
      const id = marker.dataset.track;
      const sky = id === body ? shot : skyAt(id, shot.instant, shot.camera);
      marker.style.setProperty('--alt', heightFraction(sky.altitude) * 100 + '%');
      readings.push(bodyName(id) + '高度 ' + apparentAltitude(sky.altitude).toFixed(1) + '°');
    }
    $('scrub').setAttribute('aria-valuetext', readings.join('，'));
    $('scrub').setAttribute('aria-label', '全天观测时间');
    $('best-time').hidden = !isDeep(body);
    panel.style.setProperty('--at', ((shot.instant - atMinute(date, 0)) / 86_400_000) * 100 + '%');
    document.documentElement.style.setProperty('--body-color', colorFor(body));
    document.body.dataset.body = body;
    document.body.classList.toggle('celestial', body !== 'sun');
    for (const k of keys) $('evt-' + k).setAttribute('aria-pressed', event === k && !shot.fallback);
    const key = [date, shot.camera.lat, shot.camera.lng].join();
    if (key !== lastKey || layers !== lastLayers) {
      clearTimeout(timer);
      if (!lastKey || layers !== lastLayers) redraw();
      else timer = setTimeout(redraw, 90);
      lastKey = key;
      lastLayers = layers;
    }
  }
  const ro = new ResizeObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(redraw, 60);
  });
  ro.observe($('curve'));
  return { update, stop };
}
