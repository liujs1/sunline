import { bodies, moonPhase } from './astronomy.js';
import { eventsFor } from './planning.js';
import { isDeep, bestMinute } from './timeline.js';
import { icon } from './icons.js';

export function lunarDisc(instant) {
  const phase = moonPhase(instant);
  const dir = phase.angle < 180 ? 1 : -1;
  const limb = [],
    edge = [];
  for (let n = 0; n <= 32; n++) {
    const theta = Math.PI * (n / 32 - 0.5);
    const x = dir * 23 * Math.cos(theta),
      y = 28 + 23 * Math.sin(theta);
    limb.push((28 + x).toFixed(2) + ',' + y.toFixed(2));
    edge.unshift((28 + x * (1 - 2 * phase.fraction)).toFixed(2) + ',' + y.toFixed(2));
  }
  return (
    '<svg viewBox="0 0 56 56" aria-hidden="true"><circle cx="28" cy="28" r="23" fill="#34466d" stroke="#c4d1ed" stroke-width="1.5"/><polygon fill="#fff4d1" points="' +
    [...limb, ...edge].join(' ') +
    '"/></svg>'
  );
}

export function celestialControls(state, render) {
  const root = document.querySelector('.celestial-nav');
  const menu = document.getElementById('deep-list');
  const deep = document.getElementById('deep');
  const close = () => {
    menu.hidden = true;
    deep.setAttribute('aria-expanded', false);
  };
  function choose(body) {
    close();
    state.body = body;
    const observer = state.camera || state.target;
    if (isDeep(body)) {
      state.event = 'manual';
      state.minutes = bestMinute(body, state.date, observer);
    } else {
      const events = eventsFor(body, state.date, observer);
      state.event = events.rise ? 'rise' : events.set ? 'set' : 'manual';
      state.minutes = body === 'moon' ? 1260 : 450;
    }
    render();
  }
  for (const btn of root.querySelectorAll('[data-sky]')) btn.onclick = () => choose(btn.dataset.sky);
  for (const b of bodies.filter((o) => o.id.startsWith('m') && /^m\d/.test(o.id))) {
    const btn = document.createElement('button');
    const code = document.createElement('strong');
    code.textContent = b.id.toUpperCase();
    btn.dataset.deep = b.id;
    btn.append(code, b.name);
    btn.onclick = () => choose(b.id);
    menu.append(btn);
  }
  deep.onclick = () => {
    menu.hidden = !menu.hidden;
    deep.setAttribute('aria-expanded', !menu.hidden);
  };
  document.addEventListener('pointerdown', (e) => {
    if (!root.contains(e.target)) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });
  return () => {
    const { body, shot } = state;
    const selected = /^m\d/.test(body);
    for (const item of root.querySelectorAll('[data-sky]'))
      item.setAttribute('aria-pressed', item.dataset.sky === body);
    for (const option of menu.children) option.setAttribute('aria-pressed', option.dataset.deep === body);
    deep.setAttribute('aria-pressed', selected);
    deep.querySelector('span').textContent = selected ? body.toUpperCase() : '深空';
    const badge = document.getElementById('sky-art');
    if (body === 'moon') badge.innerHTML = lunarDisc(shot.instant);
    else if (body === 'sun') badge.replaceChildren();
    else badge.replaceChildren(icon(body === 'milkyway' ? 'Orbit' : 'Sparkles'));
    const title = document.querySelector('.sun-title');
    if (title.dataset.kind !== body) {
      title.dataset.kind = body;
      title
        .querySelector('svg')
        .replaceWith(
          icon(
            body === 'sun'
              ? 'Sunrise'
              : body === 'moon'
                ? 'MoonStar'
                : body === 'milkyway'
                  ? 'Orbit'
                  : 'Telescope',
          ),
        );
    }
  };
}
