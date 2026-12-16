/* Browser controls for the dependency-free geometry prototype. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const COLORS = ['#62e5de', '#ff8c92', '#b5eb78', '#c5a2ff'];
  const SYMBOLS = ['○', '△', '□', '◇'];
  const NAMES = ['Cyan', 'Coral', 'Lime', 'Violet'];
  const KIND_NAMES = { ground: 'Ground', cover: 'Barricade', pillar: 'Pillar', gap: 'Gap', platform: 'Raised platform', ramp: 'Ramp', bridge: 'Bridge' };
  const KIND_SYMBOLS = { ground: '◇', cover: '▱', pillar: '♜', gap: '×', platform: '⬡', ramp: '↗', bridge: '═' };
  const form = $('config-form');
  const canvas = $('arena-canvas');
  const state = { level: null, busy: false, selected: null, replayTimer: null, progress: 0, view: 'iso', lastHover: undefined };
  let renderer;

  function say(message) { $('status-message').textContent = message; }
  function setError(message) {
    $('error-banner').textContent = message;
    $('error-banner').hidden = !message;
  }
  function readSettings() {
    return {
      players: Number(form.querySelector('input[name=players]:checked').value),
      size: Number($('size').value), seed: $('seed').value.trim(),
      obstacles: Number($('obstacles').value) / 100,
      elevation: Number($('elevation').value) / 100,
      features: $('features').checked
    };
  }
  function updateSliders() {
    $('obstacles-value').value = `${$('obstacles').value}%`;
    $('elevation-value').value = `${$('elevation').value}%`;
  }
  function dirty() {
    updateSliders();
    $('config-hint').textContent = 'Settings changed · generate to apply.';
    $('config-hint').classList.add('dirty');
    document.querySelectorAll('[data-preset]').forEach(button => button.classList.remove('active'));
  }
  function loadURL() {
    const query = new URLSearchParams(location.search);
    const players = Number(query.get('players'));
    if ([2, 3, 4].includes(players)) form.querySelector(`input[value="${players}"]`).checked = true;
    const requestedSize = Number(query.get('size'));
    const size = ({ 11: 13, 15: 18, 19: 23 })[requestedSize] || requestedSize;
    if ([13, 18, 23].includes(size)) $('size').value = String(size);
    if (query.has('seed') && query.get('seed').trim()) $('seed').value = query.get('seed').slice(0, 80);
    for (const name of ['obstacles', 'elevation']) {
      const value = Number(query.get(name));
      if (query.has(name) && Number.isFinite(value) && value >= 0 && value <= 80) $(name).value = String(value);
    }
    if (query.has('features')) $('features').checked = query.get('features') !== '0';
    updateSliders();
  }
  function currentURL() {
    const url = new URL(location.href);
    const config = state.level?.config || readSettings();
    const seed = state.level?.seed || config.seed;
    for (const [name, value] of Object.entries({ players: config.players, size: config.size, seed, obstacles: Math.round(config.obstacles * 100), elevation: Math.round(config.elevation * 100), features: config.features ? 1 : 0 })) url.searchParams.set(name, value);
    return url;
  }
  function saveURL() { try { history.replaceState(null, '', currentURL()); } catch (_) { /* file:// may disallow history replacement. */ } }
  function enableResults(enabled) {
    for (const name of ['export-json', 'export-png']) $(name).disabled = !enabled;
    const canReplay = enabled && state.level.trace.length > 0;
    for (const name of ['replay', 'step', 'timeline']) $(name).disabled = !canReplay;
    if (enabled && !canReplay) $('replay-label').textContent = 'No observations';
  }

  async function generate() {
    if (state.busy) return;
    $('seed').setCustomValidity('');
    if (!form.reportValidity()) return;
    const config = readSettings();
    if (!config.seed) { $('seed').setCustomValidity('Enter a seed.'); $('seed').reportValidity(); return; }
    state.busy = true;
    stopReplay();
    setError('');
    form.querySelectorAll('input,select,button').forEach(control => { control.disabled = true; });
    enableResults(false);
    $('generation-overlay').hidden = false;
    $('generate-label').textContent = 'Generating…';
    say('Reserving player pads, collapsing tile choices, and validating access…');
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 16)));
    try {
      const started = performance.now();
      const level = ArenaGenerator.generate(config);
      const elapsed = performance.now() - started;
      if (!level.validation.ok) throw new Error(level.validation.errors.join(' '));
      state.level = level;
      state.selected = null;
      state.lastHover = undefined;
      renderer.setLevel(level);
      renderer.setOptions({ view: state.view });
      renderer.zoomBy(1.15);
      updateResults(level, elapsed);
      inspect(null);
      state.progress = level.trace.length;
      $('timeline').max = String(level.trace.length);
      $('timeline').value = String(level.trace.length);
      showProgress(false);
      saveURL();
      $('config-hint').textContent = 'Seed and settings saved in the URL.';
      $('config-hint').classList.remove('dirty');
      say(`${level.config.players}-player arena ready · ${level.stats.reachable}/${level.stats.walkable} walkable tiles connected · ${level.features.length} feature markers.`);
    } catch (error) {
      setError(`${error.message}${state.level ? ' The previous arena is still shown.' : ''}`);
      say('Generation failed. Adjust the settings or try another seed.');
    } finally {
      state.busy = false;
      $('generation-overlay').hidden = true;
      form.querySelectorAll('input,select,button').forEach(control => { control.disabled = false; });
      $('generate-label').textContent = 'Generate arena';
      enableResults(Boolean(state.level));
    }
  }

  function updateResults(level, elapsed) {
    $('level-label').textContent = `ARENA / ${level.seed.toUpperCase()}`;
    $('level-badge').textContent = `${level.width} × ${level.height} CELLS · ${level.config.players} PLAYERS · ${level.spawns.length * 3} UNITS`;
    $('metric-collapses').textContent = level.stats.collapses;
    $('metric-propagations').textContent = level.stats.propagations;
    $('metric-restarts').textContent = level.stats.restarts;
    $('metric-time').textContent = `${elapsed.toFixed(1)} ms`;
    $('validation-status').replaceChildren(Object.assign(document.createElement('span'), { className: 'status-dot' }), document.createTextNode('All routes connected'));
    $('validation-status').classList.remove('invalid');
    $('reachable').textContent = `${Math.round(level.stats.connectivity * 100)}%`;
    $('reachable-bar').style.width = `${level.stats.connectivity * 100}%`;
    $('balance').textContent = `${Math.round(level.stats.balance)}/100`;
    $('balance-bar').style.width = `${level.stats.balance}%`;
    const distances = level.stats.spawnDistances.map(item => item.distance);
    $('validation-note').textContent = level.validation.warnings.length ? level.validation.warnings.join(' ') : `${level.stats.reachable} accessible tiles. Spawn routes: ${Math.min(...distances)}–${Math.max(...distances)} steps.`;
    $('team-list').replaceChildren();
    $('route-player').replaceChildren();
    level.spawns.forEach(spawn => {
      const i = spawn.player - 1;
      const row = document.createElement('div'); row.className = 'team-row';
      const name = document.createElement('span'); name.className = 'team-name';
      const symbol = document.createElement('span'); symbol.className = 'team-symbol'; symbol.style.color = COLORS[i]; symbol.textContent = SYMBOLS[i];
      name.append(symbol, document.createTextNode(`P${spawn.player} · ${NAMES[i]}`));
      const count = document.createElement('span'); count.className = 'team-count'; count.textContent = 'P / R / B';
      row.append(name, count); $('team-list').append(row);
      const option = document.createElement('option'); option.value = String(spawn.player); option.textContent = `P${spawn.player} · ${NAMES[i]}`; $('route-player').append(option);
    });
    const counts = {};
    level.tiles.forEach(tile => { counts[tile.kind] = (counts[tile.kind] || 0) + 1; });
    $('tile-mix').replaceChildren();
    Object.entries(KIND_NAMES).forEach(([kind, name]) => {
      if (!counts[kind]) return;
      const row = document.createElement('div'); row.className = 'mix-row'; row.dataset.kind = kind;
      row.append(document.createElement('span'), document.createTextNode(name));
      const count = document.createElement('strong'); count.textContent = counts[kind]; row.append(count); $('tile-mix').append(row);
    });
  }

  function inspect(index) {
    state.selected = index;
    renderer.selectCell(index);
    renderer.showPath([]);
    $('route-result').textContent = 'Select a destination to check access.';
    $('trace-route').disabled = index == null || !state.level?.tiles[index]?.walkable;
    if (index == null || !state.level) {
      $('tile-name').textContent = 'Select a tile'; $('tile-symbol').textContent = '⌖';
      $('tile-coordinate').textContent = 'Explore the generated geometry';
      ['tile-height', 'tile-walkable', 'tile-collapse'].forEach(id => { $(id).textContent = '—'; });
      return;
    }
    const level = state.level, tile = level.tiles[index];
    const x = index % level.width, y = Math.floor(index / level.width);
    $('tile-name').textContent = tile.name || KIND_NAMES[tile.kind];
    $('tile-symbol').textContent = KIND_SYMBOLS[tile.kind] || '◇';
    $('tile-coordinate').textContent = `X ${String(x).padStart(2, '0')} / Y ${String(y).padStart(2, '0')} · ${tile.id}`;
    $('tile-height').textContent = `${tile.height} levels`;
    $('tile-walkable').textContent = tile.walkable ? 'Yes' : 'Blocked';
    const step = level.trace.findIndex(entry => entry.index === index);
    $('tile-collapse').textContent = step === -1 ? 'Constrained' : `Step ${step + 1}`;
    const feature = level.features.find(item => item.x === x && item.y === y);
    const unit = level.spawns.flatMap(spawn => spawn.units.map(u => ({ ...u, player: spawn.player }))).find(item => item.x === x && item.y === y);
    $('route-result').textContent = unit ? `P${unit.player} ${{pikeman: 'Pike ram', rifleman: 'Rifle rover', bombardier: 'Bomb crawler'}[unit.type]} spawn. Trace a route from any squad.` : feature ? `${({repair: 'Repair card', shield: 'Shield card', overcharge: 'Empower card'})[feature.type] || feature.type[0].toUpperCase() + feature.type.slice(1)} marker${feature.link ? ' · linked to another tile' : ''}.` : tile.walkable ? 'Trace a movement-valid route to this tile.' : 'Obstacles and gaps cannot be traversed.';
  }
  function hover(index) {
    if (state.lastHover === index) return;
    state.lastHover = index;
    const tile = state.level?.tiles[index];
    $('hover-readout').textContent = index == null || !tile ? 'X — / Y —' : `X ${index % state.level.width} / Y ${Math.floor(index / state.level.width)} · ${tile.kind.toUpperCase()}`;
  }
  function traceRoute() {
    if (!state.level || state.selected == null) return;
    const spawn = state.level.spawns.find(item => item.player === Number($('route-player').value));
    const start = spawn.y * state.level.width + spawn.x;
    const path = ArenaGenerator.findPath(state.level, start, state.selected);
    renderer.showPath(path);
    $('route-result').textContent = path.length ? `${path.length - 1} steps from P${spawn.player} · matching ramp and bridge edges.` : 'No walkable route. Pick a traversable destination.';
    say(path.length ? `Route found: ${path.length - 1} steps from P${spawn.player}.` : 'No route to the selected tile.');
  }

  function stopReplay() {
    if (state.replayTimer != null) clearInterval(state.replayTimer);
    state.replayTimer = null;
    $('replay-icon').textContent = '▷'; $('replay-label').textContent = 'Replay collapse';
  }
  function showProgress(reveal = true) {
    if (!state.level) return;
    const total = state.level.trace.length;
    $('timeline').value = String(state.progress);
    $('step-count').textContent = `${state.progress} / ${total}`;
    if (reveal) renderer.setProgress(state.progress >= total ? null : state.progress);
  }
  function replay() {
    if (!state.level) return;
    if (state.replayTimer != null) { stopReplay(); return; }
    if (state.progress >= state.level.trace.length) state.progress = 0;
    renderer.showPath([]);
    showProgress();
    $('replay-icon').textContent = 'Ⅱ'; $('replay-label').textContent = 'Pause replay';
    say('Replaying the successful WFC pass. Reserved cells are visible before observation.');
    const amount = Math.max(1, Math.ceil(state.level.trace.length / 150));
    state.replayTimer = setInterval(() => {
      state.progress = Math.min(state.level.trace.length, state.progress + amount);
      showProgress();
      if (state.progress >= state.level.trace.length) { stopReplay(); say('Collapse replay complete.'); }
    }, 40);
  }
  function download(content, name, mime) {
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    const link = document.createElement('a'); link.href = url; link.download = name;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function safeName() { return state.level.seed.replace(/[^a-z0-9_-]/gi, '-').slice(0, 60) || 'arena'; }

  function bindControls() {
    form.addEventListener('submit', event => { event.preventDefault(); generate(); });
    form.addEventListener('input', () => { $('seed').setCustomValidity(''); dirty(); });
    form.querySelectorAll('input[name=players]').forEach(input => input.addEventListener('change', generate));
    $('size').addEventListener('change', generate);
    $('random-seed').addEventListener('click', () => {
      const bytes = new Uint32Array(1); crypto.getRandomValues(bytes);
      $('seed').value = `NEON-${bytes[0].toString(36).slice(0, 6).toUpperCase()}`;
      generate();
    });
    document.querySelectorAll('[data-preset]').forEach(button => button.addEventListener('click', () => {
      const values = { open: [15, 12], balanced: [38, 30], fortified: [65, 60] }[button.dataset.preset];
      $('obstacles').value = values[0]; $('elevation').value = values[1];
      dirty(); button.classList.add('active'); generate();
    }));
    for (const view of ['iso', 'top']) $(`view-${view}`).addEventListener('click', () => {
      state.view = view;
      renderer.setOptions({ view });
      for (const other of ['iso', 'top']) { $(`view-${other}`).classList.toggle('active', other === view); $(`view-${other}`).setAttribute('aria-selected', String(other === view)); }
    });
    $('rotate').addEventListener('click', () => renderer.rotate(Math.PI / 2));
    $('zoom-in').addEventListener('click', () => renderer.zoomBy(1.2));
    $('zoom-out').addEventListener('click', () => renderer.zoomBy(1 / 1.2));
    $('reset-camera').addEventListener('click', () => renderer.resetView());
    document.querySelectorAll('[data-layer]').forEach(input => input.addEventListener('change', () => renderer.setOptions({ [input.dataset.layer]: input.checked })));
    $('trace-route').addEventListener('click', traceRoute);
    $('route-player').addEventListener('change', () => { if (state.selected != null) traceRoute(); });
    $('replay').addEventListener('click', replay);
    $('step').addEventListener('click', () => {
      stopReplay();
      if (!state.level?.trace.length) return;
      if (state.progress >= state.level.trace.length) state.progress = 0;
      state.progress += 1; showProgress();
    });
    $('timeline').addEventListener('input', () => { stopReplay(); state.progress = Number($('timeline').value); showProgress(); });
    $('export-json').addEventListener('click', () => {
      if (!state.level) return;
      download(JSON.stringify(state.level, null, 2), `${safeName()}-${state.level.config.players}p.json`, 'application/json');
      say('Exported geometry, spawn positions, feature markers, constraints and solve trace.');
    });
    $('export-png').addEventListener('click', () => {
      if (!state.level) return;
      const link = document.createElement('a'); link.download = `${safeName()}-preview.png`; link.href = renderer.toDataURL(); link.click();
      say('Saved the current arena view as a PNG.');
    });
    $('copy-link').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(currentURL().href); say('Setup link copied. It recreates this seed and configuration.'); }
      catch (_) { say('Copy the browser address to share this seed and configuration.'); }
    });
    $('about-open').addEventListener('click', () => $('about-dialog').showModal());
    $('about-dialog').addEventListener('click', event => { if (event.target === $('about-dialog')) { const r = event.target.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) event.target.close(); } });
    canvas.addEventListener('keydown', event => {
      if (event.key === '+' || event.key === '=') { renderer.zoomBy(1.2); event.preventDefault(); }
      else if (event.key === '-') { renderer.zoomBy(1 / 1.2); event.preventDefault(); }
      else if (event.key === '0') renderer.resetView();
      else if (state.level && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault(); const width = state.level.width;
        let index = state.selected == null ? Math.floor(state.level.tiles.length / 2) : state.selected;
        const x = index % width, y = Math.floor(index / width);
        if (event.key === 'ArrowLeft' && x > 0) index -= 1;
        if (event.key === 'ArrowRight' && x < width - 1) index += 1;
        if (event.key === 'ArrowUp' && y > 0) index -= width;
        if (event.key === 'ArrowDown' && y < state.level.height - 1) index += width;
        inspect(index);
      }
    });
    window.addEventListener('pagehide', () => { stopReplay(); });
  }

  try {
    if (!window.ArenaGenerator || !window.ArenaRenderer) throw new Error('A required local script is missing. Keep index.html, generator.js, renderer.js, app.js and styles.css together.');
    renderer = new ArenaRenderer(canvas, { onSelect: inspect, onHover: hover });
    loadURL(); bindControls(); generate();
    // Read-only diagnostics are handy when embedding the generator in another game.
    window.ArenaLab = Object.freeze({ get level() { return state.level; }, get renderer() { return renderer; }, generate, version: '0.1.0' });
  } catch (error) { setError(error.message); say('The prototype could not initialize.'); }
}());
