function append(parent, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else if (['value', 'selected', 'checked'].includes(key)) element[key] = value;
    else element.setAttribute(key, value === true ? '' : value);
  }
  append(element, children);
  return element;
}

const iconPaths = {
  pulse: 'M2 12h5l3-7 4 14 3-8h5',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  network: 'M12 7v5m-6 4v-4h12v4M9 3h6v4H9z M3 16h6v5H3z M15 16h6v5h-6z',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1',
  clock: 'M12 8v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
  health: 'M12 22c5-2 8-5 8-10V5l-8-3-8 3v7c0 5 3 8 8 10z M8 12l3 3 5-6',
  settings: 'M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4',
  arrow: 'M5 12h14m-5-5 5 5-5 5',
  chevron: 'm9 6 6 6-6 6',
  back: 'm15 6-6 6 6 6',
  refresh: 'M20 7v5h-5M4 17v-5h5m-3 5a8 8 0 0 0 13-1M5 8a8 8 0 0 1 13-1l2 5',
  server: 'M4 4h16v6H4z M4 14h16v6H4z M7 7h1m-1 10h1',
  copy: 'M9 9h11v11H9z M15 5V4H4v11h1',
  layers: 'm12 3 10 5-10 5L2 8l10-5z M3 12l9 5 9-5M3 16l9 5 9-5',
  check: 'm5 12 4 4 10-10',
  info: 'M12 11v5m0-8v.1M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0z',
  warning: 'M12 8v5m0 4v.1M12 3l10 18H2z',
  search: 'm16 16 5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0z',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  close: 'm6 6 12 12M18 6 6 18',
  moon: 'M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10z',
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1m0-14-1 1M6 18l-1 1M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0z',
  logout: 'M11 4H4v16h7m2-8h9m-4-4 4 4-4 4',
  pause: 'M9 5v14m6-14v14',
  play: 'm8 5 11 7-11 7z',
};

export function icon(name, size = 18) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': 'true', fill: 'none',
    stroke: 'currentColor', 'stroke-width': '1.65', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) svg.setAttribute(key, value);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', iconPaths[name] ?? iconPaths.info);
  svg.append(path);
  return svg;
}

export function button(text, action, attrs = {}, iconName) {
  return h('button', { type: 'button', class: 'button', onclick: action, ...attrs }, iconName && icon(iconName), text);
}

export function select(label, options, value, change, attrs = {}) {
  return h('select', { 'aria-label': label, onchange: event => change(event.target.value), ...attrs },
    options.map(([key, text]) => h('option', { value: key, selected: String(key) === String(value) }, text)));
}

export function table(head, rows, empty) {
  return h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, head.map(column => h('th', { scope: 'col', ...column.attrs }, column.node ?? column)))),
    h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: head.length, class: 'empty-cell' }, empty)))));
}

export function timeTicks(labels, positions, measure, left, right) {
  const count = Math.min(labels.length, right - left > 580 ? 6 : right - left > 325 ? 4 : 3);
  const ticks = [];
  let end = left - 12;
  for (let index = 0; index < count; index++) {
    const point = Math.round((labels.length - 1) * index / Math.max(1, count - 1));
    const width = measure(labels[point]);
    const start = Math.max(left, Math.min(right - width, positions[point] - width / 2));
    if (start < end + 12 || ticks.some(tick => tick.label === labels[point])) continue;
    ticks.push({ label: labels[point], start });
    end = start + width;
  }
  return ticks;
}

export function chart(series, labels, options) {
  const canvas = h('canvas', { role: 'img', 'aria-label': options.label });
  const tip = h('output', { class: 'chart-tip', hidden: true });
  const summary = h('div', { class: 'sr-only', id: options.id }, options.description);
  const frame = h('div', { class: 'chart-frame', tabindex: '0', 'aria-label': options.label, 'aria-describedby': options.id }, canvas, tip, summary);
  let selected = -1;
  let geometry;
  const observer = new ResizeObserver(draw);
  observer.observe(frame);
  frame.cleanup = () => observer.disconnect();

  function draw() {
    const width = frame.clientWidth;
    const height = frame.clientHeight;
    if (!width || !height || !series.length) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    const ctx = canvas.getContext('2d');
    ctx.scale(ratio, ratio);
    const palette = getComputedStyle(frame);
    const foreground = palette.getPropertyValue('--muted');
    const mint = palette.getPropertyValue('--accent');
    const grid = palette.getPropertyValue('--line');
    const left = 44;
    const right = 10;
    const top = 14;
    const bottom = height - 33;
    const safeMax = Math.max(4, ...series.map(point => point.value));
    const ceiling = Math.ceil(safeMax / (safeMax > 16 ? 20 : 4)) * (safeMax > 16 ? 20 : 4);
    const span = Math.max(1, width - left - right);
    const first = series[0].time;
    const duration = series.at(-1).time - first;
    geometry = series.map(point => left + span * (duration ? (point.time - first) / duration : 0.5));
    const x = index => geometry[index];
    const y = value => bottom - (bottom - top) * value / ceiling;
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    for (let index = 0; index <= 4; index++) {
      const value = ceiling * index / 4;
      ctx.strokeStyle = grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(left, y(value));
      ctx.lineTo(width - right, y(value));
      ctx.stroke();
      ctx.fillStyle = foreground;
      ctx.fillText(options.number(value), left - 11, y(value));
    }
    ctx.textAlign = 'left';
    for (const tick of timeTicks(labels, geometry, label => ctx.measureText(label).width, left, width - right)) {
      ctx.fillText(tick.label, tick.start, height - 12);
    }
    const gradient = ctx.createLinearGradient(0, top, 0, bottom);
    gradient.addColorStop(0, options.shade ?? 'rgba(86,229,201,.24)');
    gradient.addColorStop(1, 'rgba(86,229,201,0)');
    for (let start = 0; start < series.length;) {
      if (series[start].value === null) { start++; continue; }
      let end = start + 1;
      while (end < series.length && series[end].value !== null) end++;
      const trace = () => {
        ctx.moveTo(x(start), y(series[start].value));
        for (let index = start + 1; index < end; index++) ctx.lineTo(x(index), y(series[index].value));
      };
      if (end === start + 1) {
        ctx.beginPath();
        ctx.fillStyle = mint;
        ctx.arc(x(start), y(series[start].value), 3.2, 0, 2 * Math.PI);
        ctx.fill();
      } else {
        ctx.beginPath();
        trace();
        ctx.lineTo(x(end - 1), bottom);
        ctx.lineTo(x(start), bottom);
        ctx.fillStyle = gradient;
        ctx.fill();
        ctx.beginPath();
        trace();
        ctx.strokeStyle = mint;
        ctx.lineWidth = 2.4;
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
      start = end;
    }
    if (series.length === 1 || selected >= 0) {
      const index = Math.max(0, selected);
      ctx.beginPath();
      ctx.strokeStyle = foreground;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 5]);
      ctx.moveTo(x(index), top);
      ctx.lineTo(x(index), bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      if (series[index].value !== null) {
        ctx.beginPath();
        ctx.fillStyle = mint;
        ctx.arc(x(index), y(series[index].value), 4, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
  }
  function show(index) {
    selected = Math.max(-1, Math.min(series.length - 1, index));
    tip.hidden = selected < 0;
    if (selected >= 0) tip.textContent = options.detail(series[selected]);
    draw();
  }
  frame.addEventListener('pointermove', event => {
    if (!geometry) return;
    const offset = event.clientX - frame.getBoundingClientRect().left;
    const next = geometry.findIndex(position => position >= offset);
    const index = next === -1 ? geometry.length - 1 : next > 0 && offset - geometry[next - 1] < geometry[next] - offset ? next - 1 : next;
    if (index !== selected) show(index);
  });
  frame.addEventListener('pointerleave', () => show(-1));
  frame.addEventListener('blur', () => show(-1));
  frame.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Escape') return show(-1);
    show(Math.max(0, selected + (event.key === 'ArrowRight' ? 1 : -1)));
  });
  return frame;
}
