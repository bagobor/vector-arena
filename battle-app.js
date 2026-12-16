/* Spectator controls and a pause-safe presentation clock for local AI matches. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const COLORS = ['#42f5ed', '#ff667b', '#b4f866', '#c69aff'];
  const NAMES = ['CYAN', 'CORAL', 'LIME', 'VIOLET'];
  const SYMBOLS = ['○', '△', '□', '◇'];
  const CARD_UI = {
    repair: { name: 'Repair', icon: '+', effect: '+40 health', detail: 'Restore up to 40 health to a friendly machine.' },
    shield: { name: 'Shield', icon: '⬡', effect: '½ next hit', detail: 'Reduce the next damaging hit by half. Does not stack.' },
    empower: { name: 'Empower', icon: 'ϟ', effect: '+25% attack', detail: 'Boost the next attack by 25%. Remains ready until used.' }
  };
  const LAYOUTS = {
    crossfire: { name: 'Crossfire', obstacles: 0.34, elevation: 0.46 },
    highground: { name: 'High ground', obstacles: 0.5, elevation: 0.75 },
    open: { name: 'Open circuit', obstacles: 0.16, elevation: 0.2 }
  };
  const SKILL_MS = 380;
  const PHASES = ['think', 'move', 'fire', 'impact'];
  const state = {
    game: null, shown: null, transition: null, elapsed: 0, duration: 3000,
    playing: false, stepOnce: false, speed: 1, frame: null, previousTime: null,
    selected: null, settings: null, history: [], feed: [], phase: '', hudAfter: false, hudPrepared: false,
    busy: false, view: 'iso', resumeAfterDialog: false
  };
  let renderer;

  function text(id, value) { $(id).textContent = value; }
  function say(message) { text('game-status', message); }
  function fail(error) {
    state.playing = false;
    stopClock();
    $('canvas-loading').hidden = true;
    $('battle-error').hidden = false;
    text('battle-error', `The simulation stopped: ${error.message}. Restart or choose another seed.`);
    say('Simulation stopped. The last visible state is retained.');
    updateTransport();
  }
  function readSettings() {
    return {
      players: Number($('setup-form').querySelector('[name=players]:checked').value),
      size: Number($('arena-size').value), seed: $('battle-seed').value.trim(),
      layout: $('arena-layout').value, features: $('enable-features').checked, rounds: Number($('match-rounds').value)
    };
  }
  function applySettings(settings) {
    $('battle-seed').setCustomValidity('');
    $('setup-form').querySelector(`[name=players][value="${settings.players}"]`).checked = true;
    $('arena-size').value = settings.size;
    $('battle-seed').value = settings.seed;
    $('arena-layout').value = settings.layout;
    $('enable-features').checked = settings.features;
    $('match-rounds').value = settings.rounds;
  }
  function loadSettings() {
    const q = new URLSearchParams(location.search), settings = readSettings();
    if ([2, 3, 4].includes(Number(q.get('players')))) settings.players = Number(q.get('players'));
    const requestedSize = Number(q.get('size'));
    const migratedSize = ({ 11: 13, 15: 18, 19: 23 })[requestedSize] || requestedSize;
    if ([13, 18, 23].includes(migratedSize)) settings.size = migratedSize;
    if (q.get('seed')?.trim()) settings.seed = q.get('seed').trim().slice(0, 80);
    if (Object.hasOwn(LAYOUTS, q.get('layout'))) settings.layout = q.get('layout');
    if (q.has('features')) settings.features = q.get('features') !== '0';
    if ([4, 6, 8].includes(Number(q.get('rounds')))) settings.rounds = Number(q.get('rounds'));
    applySettings(settings);
  }
  function saveSettings() {
    try {
      const url = new URL(location.href);
      url.search = '';
      for (const [key, value] of Object.entries(state.settings)) url.searchParams.set(key, typeof value === 'boolean' ? Number(value) : value);
      history.replaceState(null, '', url);
    } catch (_) { /* A standalone file may not support changing its address. */ }
  }
  function randomSeed() {
    const word = new Uint32Array(1); crypto.getRandomValues(word);
    return `NEON-${word[0].toString(36).slice(0, 6).toUpperCase()}`;
  }

  async function newMatch(settings = readSettings()) {
    if (state.busy) return;
    $('battle-seed').setCustomValidity('');
    if (!settings.seed.trim()) {
      $('battle-seed').setCustomValidity('Enter a match seed.');
      if (!$('setup-dialog').open) $('setup-dialog').showModal();
      $('battle-seed').reportValidity(); return;
    }
    state.busy = true;
    state.playing = false;
    stopClock();
    $('launch-match').disabled = true;
    $('setup-open').disabled = true;
    $('canvas-loading').hidden = false;
    $('outcome').hidden = true;
    $('battle-error').hidden = true;
    $('turn-feedback').hidden = true;
    updateTransport();
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 16)));
    try {
      const layout = LAYOUTS[settings.layout];
      const arena = ArenaGenerator.generate({ players: settings.players, size: settings.size, seed: settings.seed, obstacles: layout.obstacles, elevation: layout.elevation, features: settings.features });
      state.game = BattleEngine.create(arena, { seed: `${settings.seed}:battle`, maxRounds: settings.rounds });
      state.settings = { ...settings };
      state.transition = null; state.elapsed = 0; state.history = []; state.feed = [];
      state.selected = null; state.phase = ''; state.hudAfter = false; state.hudPrepared = false; state.stepOnce = false;
      text('actor-symbol', SYMBOLS[0]); $('actor-symbol').style.color = COLORS[0];
      text('actor-title', 'Awaiting first decision');
      text('actor-subtitle', 'One skill card, then one machine activation.');
      text('decision-player', 'P1'); $('decision-player').style.color = COLORS[0]; $('decision-player').style.borderColor = COLORS[0];
      text('decision-style', 'Planning'); text('decision-action', 'Start-of-turn skill choice');
      text('decision-reason', 'AI chooses a skill, machine, destination and action.');
      text('phase-start', 'THINK'); $('turn-progress').style.width = '0%';
      document.querySelectorAll('[data-phase]').forEach(el => el.classList.remove('active', 'done'));
      state.shown = BattleEngine.snapshot(state.game);
      renderer.setBattle(state.shown);
      renderer.resetView();
      renderer.setOptions({ view: state.view, effects: $('show-effects').checked, grid: $('show-grid').checked, spawnZones: false });
      renderer.selectCell(null); renderer.showPath([]);
      applySettings(settings); saveSettings();
      text('seed-label', settings.seed); text('map-name', layout.name); text('map-size', `${arena.width} × ${arena.height}`);
      const stagingLinks = state.game.features.filter(feature => feature.role === 'staging' && feature.stagingEnd === 'entry').length;
      text('map-summary', `${settings.rounds} rounds${state.game.overtimeLimit ? ' + overtime on ties' : ''} · ${stagingLinks ? `${stagingLinks} shared staging links · ` : ''}${arena.features.length} optional pickups & devices`);
      $('staging-key').hidden = !stagingLinks;
      $('setup-dialog').close(); state.resumeAfterDialog = false;
      $('export-log').disabled = false;
      updateHUD(state.shown); updateFeed();
      state.playing = true;
      say(`${settings.players} AI squads online. Match started.`);
      startClock();
    } catch (error) { fail(error); }
    finally {
      state.busy = false; $('launch-match').disabled = false; $('setup-open').disabled = false;
      $('canvas-loading').hidden = true; updateTransport();
      if (state.playing) startClock();
    }
  }

  function updateTransport() {
    const finished = state.game?.status === 'finished' && !state.transition;
    $('play-pause').disabled = !state.game || state.busy || finished;
    $('step-turn').disabled = !state.game || state.busy || state.playing || finished;
    $('restart').disabled = !state.game || state.busy;
    $('play-icon').innerHTML = ArenaUI.art(state.playing ? 'pause' : 'resume'); text('play-label', state.playing ? 'Pause' : 'Play');
    $('play-pause').setAttribute('aria-label', state.playing ? 'Pause' : 'Play');
    $('broadcast-dot').classList.toggle('paused', !state.playing);
    text('broadcast-status', finished ? 'MATCH COMPLETE' : state.playing ? 'AI LIVE' : 'PAUSED');
  }
  function stopClock() {
    if (state.frame != null) cancelAnimationFrame(state.frame);
    state.frame = null; state.previousTime = null;
  }
  function startClock() {
    if (!state.playing || state.frame != null || document.hidden || state.busy) return;
    state.previousTime = null;
    state.frame = requestAnimationFrame(tick);
  }
  function beginTurn() {
    if (!state.game || state.game.status !== 'running') return false;
    const transition = BattleEngine.nextTurn(state.game);
    state.transition = transition; state.elapsed = 0; state.phase = ''; state.hudAfter = false; state.hudPrepared = false;
    const attackDuration = transition.attackType === 'bombard' ? 1350 : transition.attackType === 'rifle' ? 1100 : 1000;
    state.duration = attackDuration + Math.min(transition.path.length, 7) * 35;
    if (transition.skill) state.duration = state.duration * 0.86 + SKILL_MS;
    state.shown = transition.before;
    const actor = transition.before.units.find(unit => unit.id === transition.actorId);
    const player = transition.before.players.find(item => item.id === transition.player);
    const color = COLORS[transition.player - 1] || COLORS[0];
    $('actor-symbol').innerHTML = ArenaUI.art(NAMES[transition.player - 1].toLowerCase()); $('actor-symbol').style.color = color;
    text('actor-title', `P${transition.player} ${NAMES[transition.player - 1]} · ${actor ? BattleEngine.CLASSES[actor.type].name : 'Squad'}`);
    text('actor-subtitle', transition.reason);
    text('decision-player', `P${transition.player}`); $('decision-player').style.color = color; $('decision-player').style.borderColor = color;
    text('decision-style', `${player?.style || 'Tactical'} AI`);
    const attackLabels = { melee: 'Close-range pike strike', rifle: 'Single line-of-sight shot', bombard: 'Scattered ballistic shell' };
    text('decision-action', transition.action === 'fire' ? attackLabels[transition.attackType] || 'Attack' : transition.action === 'use' ? 'Operate environment' : 'Reposition & hold');
    const stagingStep = transition.path.find(step => step.jumpRole === 'staging');
    text('decision-reason', `${transition.reason}${stagingStep ? ` Via shared staging link ${String.fromCharCode(64 + stagingStep.stagingPair)}.` : ''}`);
    $('turn-progress').style.background = color;
    text('phase-start', transition.skill ? 'SKILL' : 'THINK');
    if (transition.skill) {
      const skill = CARD_UI[transition.skill.type];
      const target = transition.before.units.find(unit => unit.id === transition.skill.targetId);
      showFeedback('skill', `${skill.name} played`, `${target ? BattleEngine.CLASSES[target.type].name : 'Friendly machine'} · ${skill.effect}`);
    } else $('turn-feedback').hidden = true;
    updateHUD(transition.before, transition.player);
    return true;
  }
  function tick(time) {
    state.frame = null;
    if (!state.playing || document.hidden || state.busy) { state.previousTime = null; return; }
    try {
      if (!state.transition && !beginTurn()) { finishMatch(); return; }
      const delta = state.previousTime == null ? 0 : Math.max(0, Math.min(100, time - state.previousTime));
      state.previousTime = time;
      state.elapsed += delta * state.speed;
      const transition = state.transition;
      const progress = Math.min(1, transition.skill
        ? state.elapsed < SKILL_MS ? state.elapsed / SKILL_MS * 0.14 : 0.14 + (state.elapsed - SKILL_MS) / (state.duration - SKILL_MS) * 0.86
        : state.elapsed / state.duration);
      renderer.setBattle(transition.before, transition, progress);
      syncSelection();
      const phase = progress < 0.14 ? 'think' : progress < 0.45 ? 'move' : progress < 0.72 ? 'fire' : 'impact';
      if (phase !== state.phase) {
        state.phase = phase;
        document.querySelectorAll('[data-phase]').forEach(el => {
          el.classList.toggle('active', el.dataset.phase === phase);
          el.classList.toggle('done', PHASES.indexOf(el.dataset.phase) < PHASES.indexOf(phase));
        });
        if (phase === 'move') $('turn-feedback').hidden = true;
      }
      $('turn-progress').style.width = `${progress * 100}%`;
      if (progress >= 0.14 && !state.hudPrepared) {
        state.hudPrepared = true; state.shown = transition.prepared || transition.before;
        updateHUD(state.shown, transition.player);
      }
      if (progress >= 0.72 && !state.hudAfter) {
        state.hudAfter = true; state.shown = transition.after;
        updateHUD(transition.after, transition.player);
        appendFeed(transition);
        const feedback = transition.feedback;
        const award = transition.relayAward;
        if (transition.overtime) {
          showFeedback('overtime', `Scores tied · Overtime ${transition.overtime.round}/${transition.overtime.limit}`, `${feedback ? `${feedback.title}. ` : ''}Every surviving squad gets one more activation; scores are checked after the full round.`);
          say(`Scores tied. Overtime round ${transition.overtime.round} of ${transition.overtime.limit} is next.`);
        } else if (feedback) showFeedback(feedback.kind, feedback.title, `${feedback.detail}${award ? ` · P${award.player} relay +${award.points} PT` : ''}`);
      }
      if (progress >= 1) {
        state.history.push(summarize(transition));
        state.shown = transition.after;
        renderer.setBattle(state.shown);
        state.transition = null;
        if (state.game.status === 'finished') { finishMatch(); return; }
        if (state.stepOnce) {
          state.stepOnce = false; state.playing = false;
          updateTransport(); say('One AI turn completed.'); return;
        }
      }
      if (state.playing) state.frame = requestAnimationFrame(tick);
    } catch (error) { fail(error); }
  }
  function summarize(turn) {
    return {
      turn: turn.after.turn, round: turn.before.round, player: turn.player, actorId: turn.actorId,
      action: turn.action, attackType: turn.attackType, reason: turn.reason, path: turn.path, melee: turn.melee, shot: turn.shot,
      impact: turn.impact, hits: turn.hits, pickups: turn.pickups,
      destroyed: turn.destroyed, interaction: turn.interaction, skill: turn.skill,
      relayAward: turn.relayAward, overtime: turn.overtime || null, feedback: turn.feedback, log: turn.log
    };
  }
  function togglePlay() {
    if (!state.game || state.busy || (state.game.status === 'finished' && !state.transition)) return;
    state.stepOnce = false; state.playing = !state.playing;
    if (state.playing) { startClock(); say('AI match resumed.'); }
    else { stopClock(); say('Paused. Inspect units or advance one turn.'); }
    updateTransport();
  }
  function stepTurn() {
    if (!state.game || state.playing || state.busy || (state.game.status === 'finished' && !state.transition)) return;
    state.stepOnce = true; state.playing = true; startClock(); updateTransport();
    say('Playing one AI turn.');
  }

  function updateHUD(snapshot, activePlayer = snapshot.activePlayer) {
    const active = state.transition?.actorId;
    ArenaUI.update(snapshot, activePlayer, state.settings, false);
    text('alive-count', `${snapshot.units.filter(u => u.alive).length} ONLINE`);
    const shownRound = state.transition?.before.round || snapshot.round;
    const nextOvertime = state.hudAfter ? state.transition?.overtime : null;
    const overtimeRound = nextOvertime?.round || Math.max(0, shownRound - snapshot.maxRounds);
    text('round-label', overtimeRound ? nextOvertime ? 'NEXT: OVERTIME' : 'OVERTIME' : 'ROUND');
    text('round-number', overtimeRound ? `${overtimeRound} / ${snapshot.overtimeLimit}` : `${String(shownRound).padStart(2, '0')} / ${String(snapshot.maxRounds).padStart(2, '0')}`);
    text('spectator-label', overtimeRound ? 'AI SPECTATOR · OVERTIME' : 'SPECTATOR MODE');
    $('battle-viewport').classList.toggle('in-overtime', overtimeRound > 0);
    text('turn-number', String(state.transition ? state.transition.before.turn + 1 : snapshot.turn).padStart(3, '0'));
    text('attacks-stat', snapshot.stats.attacks); text('kills-stat', snapshot.stats.kills); text('pickups-stat', snapshot.stats.pickups);
    $('squads').replaceChildren();
    snapshot.players.forEach(player => {
      const units = snapshot.units.filter(unit => unit.player === player.id);
      const alive = units.filter(unit => unit.alive).length;
      const card = document.createElement('article');
      card.className = `squad${activePlayer === player.id && snapshot.status !== 'finished' ? ' active' : ''}${alive ? '' : ' eliminated'}`;
      card.style.setProperty('--team-color', COLORS[player.id - 1]);
      const heading = document.createElement('div'); heading.className = 'squad-title';
      const title = document.createElement('strong'); title.textContent = `${SYMBOLS[player.id - 1]} P${player.id} ${NAMES[player.id - 1]}`;
      const count = document.createElement('span'); count.textContent = alive ? `${alive}/3 ONLINE` : 'ELIMINATED';
      heading.append(title, count); card.append(heading);
      const style = document.createElement('span'); style.className = 'squad-style'; style.textContent = `${player.style} AI`; card.append(style);
      const score = document.createElement('strong'); score.className = 'squad-score'; score.textContent = `${player.score} PT`; style.append(score);
      for (const unit of units) {
        const button = document.createElement('button'); button.className = `unit-row${unit.alive ? '' : ' dead'}${(state.selected || active) === unit.id ? ' selected' : ''}`;
        button.dataset.unit = unit.id;
        button.setAttribute('aria-label', `Inspect P${player.id} ${BattleEngine.CLASSES[unit.type].name}, ${unit.hp} of ${unit.maxHp} health`);
        const letter = document.createElement('span'); letter.className = 'unit-letter'; letter.innerHTML = ArenaUI.art(unit.type) + BattleEngine.CLASSES[unit.type].name;
        const bar = document.createElement('span'); bar.className = 'unit-health';
        const fill = document.createElement('i'); fill.style.width = `${100 * unit.hp / unit.maxHp}%`; bar.append(fill);
        const hp = document.createElement('span'); hp.className = 'unit-hp'; hp.textContent = unit.alive ? Math.ceil(unit.hp) : '×';
        const buff = document.createElement('span'); buff.className = 'unit-buff'; buff.textContent = unit.shield ? '⬡' : unit.overcharge ? 'ϟ' : '';
        button.append(letter, bar, hp, buff); card.append(button);
      }
      const hand = document.createElement('div'); hand.className = 'squad-hand';
      const label = document.createElement('span'); label.textContent = 'HAND'; hand.append(label);
      for (const skill of player.hand) {
        const token = document.createElement('span'); token.className = 'hand-token'; token.innerHTML = ArenaUI.art(skill.type);
        token.title = `${CARD_UI[skill.type].name}: ${CARD_UI[skill.type].detail}`; token.setAttribute('aria-label', CARD_UI[skill.type].name); hand.append(token);
      }
      if (!player.hand.length) { const empty = document.createElement('span'); empty.textContent = 'EMPTY'; hand.append(empty); }
      card.append(hand);
      $('squads').append(card);
    });
    updateHand(snapshot, activePlayer);
    updateInspector(snapshot);
    syncSelection();
  }
  function showFeedback(kind, title, detail) {
    const box = $('turn-feedback'); box.hidden = false; box.dataset.kind = kind;
    text('feedback-title', title); text('feedback-detail', detail);
  }
  function updateHand(snapshot, playerId) {
    const player = snapshot.players.find(p => p.id === playerId) || snapshot.players[0];
    const skill = state.transition?.skill;
    text('hand-owner', `${NAMES[player.id - 1]} cards`);
    $('hand-owner').style.color = COLORS[player.id - 1];
    text('hand-count', `${player.hand.length} / ${BattleEngine.HAND_LIMIT} held`);
    text('hand-rule', skill && state.hudPrepared ? `${CARD_UI[skill.type].name} used this turn · pickups are available next turn` : 'AI may play one card before moving · pickups add cards to this hand');
    const cards = $('skill-cards'); cards.replaceChildren();
    for (const card of player.hand) {
      const meta = CARD_UI[card.type], item = document.createElement('div');
      item.className = `skill-card${skill?.cardId === card.id && !state.hudPrepared ? ' playing' : ''}`;
      item.title = meta.detail; item.setAttribute('aria-label', `${meta.name}, ${meta.effect}`);
      const icon = document.createElement('b'); icon.innerHTML = ArenaUI.art(card.type); item.dataset.type = card.type;
      const copy = document.createElement('div'), name = document.createElement('strong'), effect = document.createElement('span');
      name.textContent = meta.name; effect.textContent = meta.effect; copy.append(name, effect); item.append(icon, copy); cards.append(item);
    }
    if (!player.hand.length) { const empty = document.createElement('p'); empty.className = 'empty-hand'; empty.textContent = 'Collect a card marker to replenish this hand.'; cards.append(empty); }
  }
  function syncSelection() {
    if (!state.selected) { renderer.selectCell(null); return; }
    if (!state.shown?.units.some(u => u.id === state.selected && u.alive)) { renderer.selectCell(null); return; }
    const unit = renderer.getDisplayedUnits().find(u => u.id === state.selected && u.alive);
    renderer.selectCell(unit ? Math.round(unit.y) * state.shown.arena.width + Math.round(unit.x) : null);
  }
  function updateInspector(snapshot) {
    const unit = snapshot.units.find(u => u.id === (state.selected || state.transition?.actorId)) || snapshot.units.find(u => u.alive && u.player === snapshot.activePlayer) || snapshot.units[0];
    if (!unit) return;
    const cls = BattleEngine.CLASSES[unit.type], color = COLORS[unit.player - 1];
    const container = $('unit-info'); container.replaceChildren();
    const title = document.createElement('div'); title.className = 'unit-intel-title';
    const name = document.createElement('strong'); name.textContent = `P${unit.player} · ${cls.name}`; name.style.color = color;
    const location = document.createElement('span'); location.textContent = unit.alive ? `${unit.x}, ${unit.y}` : 'OFFLINE'; title.append(name, location);
    const health = document.createElement('div'); health.className = 'unit-intel-health';
    const bar = document.createElement('div'), fill = document.createElement('i'); fill.style.background = color; fill.style.width = `${100 * unit.hp / unit.maxHp}%`; bar.append(fill);
    const hp = document.createElement('span'); hp.textContent = `${Math.ceil(unit.hp)} / ${unit.maxHp}`; health.append(bar, hp);
    const facts = document.createElement('dl'); facts.className = 'unit-facts';
    const rangeLabel = `${cls.minRange}–${cls.range}`;
    for (const [key, value] of [['MOVE', cls.move], ['RANGE', rangeLabel], ['DAMAGE', cls.damage], ['ARMOR', `${Math.round(cls.armor * 100)}%`]]) {
      const field = document.createElement('div'), label = document.createElement('dt'), val = document.createElement('dd'); label.textContent = key; val.textContent = value; field.append(label, val); facts.append(field);
    }
    const effect = document.createElement('p'); effect.className = 'unit-effect';
    const buffs = [unit.shield ? 'Shield · next hit halved' : '', unit.overcharge ? 'Empower · next attack +25%' : ''].filter(Boolean);
    effect.textContent = buffs.length ? buffs.join(' · ') : cls.description;
    container.append(title, machinePreview(unit, color), health, facts, effect);
  }

  function machinePreview(unit, color) {
    const model = renderer.getMachineModel(unit);
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'machine-preview');
    svg.setAttribute('viewBox', '0 0 220 96');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `${BattleEngine.CLASSES[unit.type].name} mechanical chassis`);
    const project = ([x, y, z]) => [(x - y) * 0.82, (x + y) * 0.38 - z];
    const lines = model.lines.map(line => ({ ...line, points: line.points.map(project) }));
    const points = lines.flatMap(line => line.points);
    const minX = Math.min(...points.map(p => p[0])), maxX = Math.max(...points.map(p => p[0]));
    const minY = Math.min(...points.map(p => p[1])), maxY = Math.max(...points.map(p => p[1]));
    const scale = Math.min(184 / Math.max(0.1, maxX - minX), 72 / Math.max(0.1, maxY - minY));
    const point = ([x, y]) => `${(110 + (x - (minX + maxX) / 2) * scale).toFixed(2)},${(48 + (y - (minY + maxY) / 2) * scale).toFixed(2)}`;
    for (const line of lines) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', `M${line.points.map(point).join('L')}${line.closed ? 'Z' : ''}`);
      path.setAttribute('stroke', color);
      path.setAttribute('stroke-width', line.width || 1);
      svg.append(path);
    }
    return svg;
  }
  function appendFeed(turn) {
    const messages = turn.log?.length ? turn.log : [turn.reason];
    for (const message of messages) state.feed.unshift({ turn: turn.after.turn, player: turn.player, message });
    updateFeed();
  }
  function updateFeed() {
    text('feed-count', `${state.feed.length} EVENTS`);
    const feed = $('combat-feed'), full = $('full-feed'); feed.replaceChildren(); full.replaceChildren();
    if (!state.feed.length) {
      const item = document.createElement('li'); item.className = 'feed-empty'; item.textContent = 'Waiting for first contact.'; feed.append(item); return;
    }
    for (const event of state.feed) {
      const item = document.createElement('li'), time = document.createElement('span'), message = document.createElement('span');
      time.className = 'feed-time'; time.textContent = String(event.turn).padStart(2, '0');
      message.className = 'feed-message'; message.textContent = event.message;
      item.style.borderLeftColor = COLORS[event.player - 1]; item.append(time, message); full.append(item);
      if (feed.children.length < 10) feed.append(item.cloneNode(true));
    }
  }
  function finishMatch() {
    state.playing = false; state.stepOnce = false; stopClock();
    state.shown = BattleEngine.snapshot(state.game);
    renderer.setBattle(state.shown); updateHUD(state.shown);
    const winner = state.game.winner, reasons = {
      'last-squad-standing': 'The last squad standing controls the arena.',
      'mutual-destruction': 'Every squad was eliminated.',
      'turn-limit-hp': 'Turn limit reached. Surviving health and unit count decide the result.',
      'turn-limit-draw': 'Turn limit reached with tied surviving squads.',
      'round-limit-score': 'Final round complete. The highest surviving squad score wins.',
      'round-limit-draw': 'Final round complete with tied leading scores.',
      'turn-limit-score': 'Turn limit reached. The highest surviving squad score wins.',
      'overtime-score': 'Overtime complete. A unique scoring leader emerged after the full round.',
      'overtime-draw': `Still tied after ${state.game.overtimeLimit} complete overtime rounds.`
    };
    text('outcome-title', winner == null ? 'Match drawn.' : `${NAMES[winner - 1]} wins.`);
    $('outcome-title').style.color = winner == null ? '#dbe9ed' : COLORS[winner - 1];
    text('outcome-eyebrow', state.game.overtimeRound ? 'OVERTIME COMPLETE' : 'MATCH COMPLETE');
    text('outcome-detail', `${reasons[state.game.endReason] || 'The match has concluded.'} ${state.game.turn} turns · ${state.game.stats.attacks} attacks · ${state.game.stats.kills} ${state.game.stats.kills === 1 ? 'elimination' : 'eliminations'}.`);
    const standings = $('outcome-scores'); standings.replaceChildren();
    for (const player of [...state.game.players].sort((a, b) => b.score - a.score || a.id - b.id)) {
      const row = document.createElement('div'); row.style.color = COLORS[player.id - 1];
      const name = document.createElement('span'), score = document.createElement('strong');
      const alive = state.game.units.some(unit => unit.alive && unit.player === player.id);
      name.textContent = `P${player.id} ${NAMES[player.id - 1]}${alive ? '' : ' · OUT'}`; score.textContent = `${player.score} PT`; row.append(name, score); standings.append(row);
    }
    $('turn-feedback').hidden = true;
    $('outcome').hidden = false;
    text('actor-title', winner == null ? 'Match drawn' : `P${winner} ${NAMES[winner - 1]} · Victory`);
    text('actor-subtitle', reasons[state.game.endReason] || 'Match complete.');
    say(winner == null ? 'Match complete: draw.' : `Match complete: P${winner} ${NAMES[winner - 1]} wins.`);
    updateTransport();
  }

  function inspectCell(index) {
    if (index == null || !state.shown) return;
    const shownUnit = renderer.getUnitAtCell?.(index);
    const id = typeof shownUnit === 'string' ? shownUnit : shownUnit?.id;
    const unit = id ? state.shown.units.find(u => u.id === id) : state.shown.units.find(u => u.alive && u.y * state.shown.arena.width + u.x === index);
    if (!unit) return;
    state.selected = unit.id; renderer.selectCell(index); updateHUD(state.shown, state.transition?.player);
  }
  function openSetup() {
    if (state.busy) return;
    state.resumeAfterDialog = state.playing;
    state.playing = false; stopClock(); updateTransport();
    if (state.settings) applySettings(state.settings);
    $('setup-dialog').showModal();
  }
  function exportLog() {
    if (!state.game) return;
    const turns = state.history.slice();
    const pending = state.transition ? summarize(state.transition) : null;
    const payload = { version: 3, settings: state.settings, battleSeed: state.game.seed, classes: BattleEngine.CLASSES, skills: BattleEngine.SKILLS, turns, pendingTurn: pending, finalState: state.shown };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = `${state.settings.seed.replace(/[^a-z0-9_-]/gi, '-').slice(0, 60)}-battle.json`; document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    say('Match log exported with decisions, impacts, and visible state.');
  }

  function bindControls() {
    $('play-pause').addEventListener('click', togglePlay);
    $('step-turn').addEventListener('click', stepTurn);
    $('restart').addEventListener('click', () => newMatch({ ...state.settings }));
    $('outcome-rematch').addEventListener('click', () => newMatch({ ...state.settings }));
    $('outcome-new').addEventListener('click', () => newMatch({ ...state.settings, seed: randomSeed() }));
    $('setup-open').addEventListener('click', openSetup);
    $('setup-close').addEventListener('click', () => $('setup-dialog').close());
    $('setup-dialog').addEventListener('close', () => {
      if (state.resumeAfterDialog && !state.busy && state.game && (state.game.status === 'running' || state.transition)) {
        state.playing = true; startClock(); updateTransport();
      }
      state.resumeAfterDialog = false;
    });
    $('setup-form').addEventListener('submit', event => { event.preventDefault(); newMatch(); });
    $('battle-seed').addEventListener('input', () => $('battle-seed').setCustomValidity(''));
    $('randomize-seed').addEventListener('click', () => { $('battle-seed').setCustomValidity(''); $('battle-seed').value = randomSeed(); });
    document.querySelectorAll('[data-speed]').forEach(button => button.addEventListener('click', () => {
      state.speed = Number(button.dataset.speed);
      document.querySelectorAll('[data-speed]').forEach(other => { const active = other === button; other.classList.toggle('active', active); other.setAttribute('aria-pressed', String(active)); });
      say(`Playback speed: ${state.speed}×. AI decisions remain unchanged.`);
    }));
    for (const view of ['iso', 'top']) $(`view-${view}`).addEventListener('click', () => {
      state.view = view; renderer.setOptions({ view });
      for (const v of ['iso', 'top']) { $(`view-${v}`).classList.toggle('active', v === view); $(`view-${v}`).setAttribute('aria-selected', String(v === view)); }
    });
    $('camera-rotate').addEventListener('click', () => renderer.rotate(Math.PI / 2));
    $('camera-plus').addEventListener('click', () => renderer.zoomBy(1.16));
    $('camera-minus').addEventListener('click', () => renderer.zoomBy(1 / 1.16));
    $('camera-reset').addEventListener('click', () => { renderer.resetView(); });
    $('show-effects').addEventListener('change', event => renderer.setOptions({ effects: event.target.checked }));
    $('show-grid').addEventListener('change', event => renderer.setOptions({ grid: event.target.checked }));
    $('squads').addEventListener('click', event => {
      const button = event.target.closest('[data-unit]'); if (!button || !state.shown) return;
      $('squads-dialog').close();
      state.selected = button.dataset.unit;
      const unit = state.shown.units.find(u => u.id === state.selected);
      renderer.selectCell(unit ? unit.y * state.shown.arena.width + unit.x : null);
      updateHUD(state.shown, state.transition?.player);
    });
    $('clear-inspector').addEventListener('click', () => { state.selected = null; renderer.selectCell(null); if (state.shown) updateHUD(state.shown, state.transition?.player); });
    $('export-log').addEventListener('click', exportLog);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopClock(); else if (state.playing) startClock();
    });
    document.addEventListener('keydown', event => {
      if (document.querySelector('dialog[open]') || /^(INPUT|SELECT|TEXTAREA|BUTTON|A)$/.test(event.target.tagName)) return;
      if (event.code === 'Space') { event.preventDefault(); togglePlay(); }
      if (event.code === 'ArrowRight' && !state.playing) { event.preventDefault(); stepTurn(); }
    });
    window.addEventListener('pagehide', stopClock);
    window.addEventListener('pageshow', () => { if (state.playing) startClock(); });
  }

  try {
    if (!window.ArenaGenerator || !window.BattleEngine || !window.BattleRenderer) throw new Error('A game script is missing. Keep all prototype files together.');
    renderer = new BattleRenderer($('battle-canvas'), { onSelect: inspectCell });
    loadSettings(); bindControls();
    // Console-friendly diagnostics; simulation decisions come only from BattleEngine.
    window.VectorArena = Object.freeze({ get game() { return state.game; }, get transition() { return state.transition; }, get playing() { return state.playing; }, get renderer() { return renderer; }, version: '0.8.0' });
    newMatch();
  } catch (error) { fail(error); }
}());
