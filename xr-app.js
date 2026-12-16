/* Quest tabletop tactics: one human squad, native hand/controller rays and worker AI. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id), M = ArenaXRCore;
  const canvas = $('xr-canvas'), timeline = new M.Timeline(), draft = new ArenaXRHuman.Draft(1);
  const gestures = new ArenaXRGestures.Controller();
  let placementStorage = null;
  try { placementStorage = window.localStorage; } catch (_) { /* Session-only placement remains available. */ }
  const placement = new ArenaXRPlacement.Manager({ storage: placementStorage });
  const sharedBoard = new ArenaTableSync.Board();
  const completedHandActions = new Set();
  const choiceNodes = new Map(), choiceKeys = new Map();
  const DESKTOP_FOV = .53;
  const desktopCamera = () => ({ yaw: Math.PI + .62, pitch: .64, distance: 1 });
  const NAMES = ['CYAN', 'CORAL', 'LIME', 'VIOLET'];
  const state = { recap: null, playing: false, singleStep: false, pending: false, matchId: 0, settings: null, selectedId: null,
    session: null, mode: null, space: null, floor: false, entering: false, lost: false, placed: false,
    recenter: false, heightOffset: 0, previous: null, desktopFrame: null, xrFrame: null, uiTime: 0,
    table: { position: [0, 0, 0], yaw: 0, scale: 1.2 }, camera: desktopCamera(),
    hoverId: null, hoverCell: null, humanView: null, humanMenu: false, unitMenuOpen: true, manipulation: null, previewId: 0, rays: [], hands: [], lastViewer: null, planningMs: 0, intervals: [], frames: 0,
    placementView: null, placementPanel: null, placementMenu: false,
    capabilities: { vr: false, ar: false }, logs: [], lastSession: null, inputs: 'No tracked input', performanceLabel: 'FRAME CADENCE / WAITING', desktopAntialias: null, xrRendering: null, error: null };
  let gl, renderer, worker, lobby, room = null, disconnected = false;
  const queuedTurns = [];
  const localSquad = () => NAMES[draft.player - 1];
  const network = () => !!room;
  const log = message => { state.logs.push({ time: new Date().toISOString(), message }); if (state.logs.length > 80) state.logs.shift(); };
  const text = (id, value) => { if ($(id).textContent !== value) $(id).textContent = value; };
  function fail(error) {
    state.playing = false; state.singleStep = false; state.pending = false; state.error = error.message || String(error);
    $('xr-error').hidden = false; text('xr-error', state.error); log(state.error); updateUI();
    // Recover to the visible launch page instead of leaving inert controls in XR.
    if (state.session && !state.entering) { const session = state.session; session.end().catch(() => endSession(session)); }
  }
  function readSettings() {
    return { players: Number($('players').value), size: Number($('size').value), layout: $('layout').value,
      rounds: Number($('rounds').value), seed: $('seed').value.trim(), features: $('features').checked, humanPlayer: 1 };
  }
  function loadQuery() {
    const q = new URLSearchParams(location.search);
    for (const [id, choices] of Object.entries({ players: ['2', '3', '4'], size: ['13', '18', '23'], rounds: ['4', '6', '8'], layout: ['crossfire', 'highground', 'open'] }))
      if (choices.includes(q.get(id))) $(id).value = q.get(id);
    if (q.get('seed')?.trim()) $('seed').value = q.get('seed').trim().slice(0, 80);
    if (q.has('features')) $('features').checked = q.get('features') !== '0';
  }
  function newMatch() {
    if (network()) { lobby.open(); return; }
    if (!worker || !gl || state.lost) return;
    draft.player = 1; draft.multiplayer = false;
    cancelHands();
    if (!$('xr-setup').reportValidity()) return;
    const settings = readSettings();
    if (!settings.seed) { fail(new Error('Enter a match seed.')); return; }
    state.error = null; $('xr-error').hidden = true;
    state.recap = null; state.settings = settings; state.matchId++; state.pending = true; state.playing = true; state.singleStep = false;
    $('result').hidden = true; $('unit-menu').hidden = true;
    state.selectedId = null; timeline.reset(null); draft.reset(null); state.previewId++; state.humanView = null; state.humanMenu = false; state.unitMenuOpen = true; state.hoverCell = null; state.previous = null;
    worker.postMessage({ type: 'new', id: state.matchId, settings });
    const url = new URL(location.href); url.search = new URLSearchParams(Object.entries(settings).map(([k, v]) => [k, typeof v === 'boolean' ? Number(v) : v])).toString();
    history.replaceState(null, '', url); log(`Match ${settings.seed}, ${settings.players} squads, ${settings.size} cells.`); updateUI();
  }
  // Polls advance the server cursor independently of the local animation clock.
  function nextNetworkEvent() {
    if (timeline.event || !queuedTurns.length) return;
    const event = queuedTurns.shift();
    state.pending = false; draft.pending = false; state.previewId++; state.humanView = null;
    timeline.accept(event, event.player === draft.player ? 1800 : 1100);
  }
  function receiveRoom(data) {
    const oldHost = room?.host;
    const entering = !room || room.match !== data.match || (room.phase !== data.phase && data.phase === 'lobby');
    room = lobby.client.room;
    // Shared-space discovery can be scoped to a page. Give the root and invite
    // entry points the same path before starting the immersive session.
    if (entering && sharedMatch()) history.replaceState(null, '', new URL('xr.html', location.href));
    if (arPlacement() && (entering || oldHost !== room.host)) {
      cancelHands(); beginPlacement();
    }
    if (entering || data.game) {
      cancelHands(); state.matchId++; state.previewId++;
      state.error = null; $('xr-error').hidden = true;
      state.playing = true; state.pending = false; state.singleStep = false; state.recap = null;
      state.selectedId = state.hoverCell = state.humanView = state.previous = null;
      state.humanMenu = false; state.unitMenuOpen = true;
      queuedTurns.length = 0;
      draft.player = lobby.client.player; draft.multiplayer = true; draft.reset(null);
      state.settings = { ...room.settings, humanPlayer: draft.player };
      timeline.reset(data.game || null);
      $('result').hidden = true; $('unit-menu').hidden = true;
      if (data.game) syncHumanTurn();
    }
    if (data.events?.length) {
      queuedTurns.push(...data.events);
      nextNetworkEvent();
    }
    updateUI();
  }
  function connection(online) {
    disconnected = !online;
    if (!online) {
      state.previewId++; draft.pending = false;
      state.humanView = null;
    } else if (network()) {
      state.pending = false;
      if (humanTurn()) requestPreview();
    }
    updateUI();
  }
  function leaveRoom() {
    room = null; disconnected = false; queuedTurns.length = 0;
    if (arPlacement() && sharedBoard.active) beginPlacement();
    newMatch();
  }
  function sendDecision(type, requestId) {
    const id = state.matchId, expectedTurn = timeline.game.turn, decision = draft.decision;
    if (!network()) {
      worker.postMessage({ type, id, expectedTurn, decision, ...(type === 'human' ? { playerId: draft.player } : { requestId }) });
      return;
    }
    const client = lobby.client;
    const request = type === 'human' ? client.submit(decision, expectedTurn) : client.preview(decision, expectedTurn)
      .then(options => simulationMessage({ type, id, expectedTurn, requestId, options }));
    request.catch(error => {
      if (state.matchId !== id || requestId !== state.previewId || timeline.game?.turn !== expectedTurn || timeline.event) return;
      state.pending = false; draft.pending = false; draft.checkedDecision = null;
      draft.message = error.message;
      if (!disconnected && type === 'human') requestPreview();
      refreshHumanView(); updateUI();
    });
  }
  function simulationMessage(message) {
    if (message.id !== state.matchId) return;
    if (message.type === 'preview') {
      if (message.requestId !== state.previewId || message.expectedTurn !== timeline.game?.turn || !humanTurn()) return;
      draft.accept(message.options); refreshHumanView(); updateUI(); return;
    }
    if (message.type === 'rejected') {
      if (message.requestId !== undefined && message.requestId !== state.previewId) return;
      state.pending = false; draft.pending = false;
      if (message.game) { timeline.reset(message.game); draft.reset(message.game); }
      draft.message = message.message; log('Command rejected: ' + message.message);
      requestPreview(); updateUI(); return;
    }
    state.pending = false;
    if (message.type === 'error') { fail(new Error(message.message)); return; }
    if (message.type === 'ready' && (message.humanPlayer !== 1 || message.protocolVersion !== 3)) { fail(new Error('The simulation worker is out of date. Reload this page to start a human match.')); return; }
    if (message.type === 'ready' || message.type === 'human-turn') { timeline.reset(message.game); syncHumanTurn(); }
    if (message.type === 'turn') { timeline.accept(message.event, message.event.player === draft.player ? 1800 : 1100); state.planningMs = message.planningMs || 0; state.previewId++; state.humanView = null; draft.pending = false; }
    if (message.type === 'finished') state.playing = state.singleStep = false;
    updateUI();
  }
  function humanTurn() { return !!(!state.error && !disconnected && !state.pending && !timeline.event && !queuedTurns.length && timeline.game?.status === 'running' && timeline.game.activePlayer === draft.player); }
  function arPlacement() { return state.mode === 'immersive-ar' && placement.active; }
  function placementBlocks() { return arPlacement() && (!!state.placementView?.blocksGame || state.placementMenu); }
  function sharedMatch() { return room?.settings.sharedTable === true && room.phase === 'playing'; }
  function beginPlacement() {
    const { session, space, mode, table, floor } = state;
    if (mode === 'immersive-ar' && sharedMatch()) sharedBoard.begin(session, space, lobby.client);
    else sharedBoard.end();
    placement.begin(session, space, { mode, table, floor, sessionOnly: sharedBoard.active });
    state.placementMenu = false; state.placementPanel = null; state.placed = false;
    completedHandActions.clear(); refreshPlacement();
  }
  function refreshPlacement() { if (arPlacement()) state.placementView = sharedBoard.view(placement.view()); }
  function canGrabArena() {
    if (sharedBoard.following || sharedBoard.marking) return false;
    return !arPlacement() || (!state.placementMenu && state.placementView?.tableVisible &&
      (!state.placementView.blocksGame || state.placementView.phase === 'editing'));
  }
  function refreshHumanView() { state.humanView = humanTurn() ? draft.view(state.hoverCell) : null; }
  function requestPreview() {
    if (!humanTurn()) return;
    draft.pending = true; const requestId = ++state.previewId;
    sendDecision('preview', requestId);
    refreshHumanView();
  }
  function syncHumanTurn() {
    if (timeline.event || !timeline.game || draft.game?.turn === timeline.game.turn && draft.game?.seed === timeline.game.seed && draft.game?.status === timeline.game.status) return;
    draft.reset(timeline.game); state.humanMenu = false; state.unitMenuOpen = true; state.hoverCell = null; state.selectedId = null; state.previewId++;
    if (humanTurn()) { state.singleStep = false; requestPreview(); log('Your turn. Choose a ' + localSquad() + ' machine.'); }
    else refreshHumanView();
  }
  function viewerLocal() {
    const pose = state.session && state.lastViewer;
    const eye = pose ? [pose[12], pose[13], pose[14]] : camera().eye;
    return M.transform(M.inverseTable(state.table), eye);
  }
  function controls() {
    const buttons = localButtons();
    if (sharedBoard.following) for (const button of buttons)
      if (['larger', 'smaller', 'raise', 'lower'].includes(button.id)) button.disabled = true;
    return sharedBoard.railTurns ? M.faceRail(buttons, sharedBoard.railTurns) : buttons;
  }
  function localButtons() {
    if (!state.session || gestures.blocked || placementBlocks()) return [];
    if (humanTurn() && !state.humanMenu) {
      let context = null;
      if (draft.actor) {
        const game = timeline.game, n = game.arena.width, at = draft.destination || draft.actor;
        const height = M.surfaceHeight(game.arena.tiles[at.y * n + at.x]);
        context = { anchor: [(at.x - (n - 1) / 2) / n, (height + .65) / n, (at.y - (n - 1) / 2) / n],
          viewer: viewerLocal(), scale: state.table.scale, open: state.unitMenuOpen };
      }
      return draft.buttons(context);
    }
    const buttons = M.buttons(state.playing, timeline.game?.status === 'finished', !!state.session);
    if (network()) for (const button of buttons) {
      if (['play', 'step', 'restart'].includes(button.id)) button.disabled = true;
    }
    if (arPlacement()) buttons[3] = { ...buttons[3], id: 'placement-menu', label: 'TABLE SETUP' };
    if (humanTurn()) {
      buttons[0] = { ...buttons[0], id: 'human-back', label: 'BACK', disabled: false, active: true };
      buttons[1] = { ...buttons[1], id: 'human-clear', label: 'CLEAR PLAN', disabled: draft.pending };
    }
    return buttons;
  }
  function humanAction(action) {
    if (!humanTurn() || gestures.blocked || placementBlocks()) return;
    if (action === 'human-actions') { state.unitMenuOpen = true; updateUI(); return; }
    if (action === 'human-menu' || action === 'human-back') { state.humanMenu = action === 'human-menu'; updateUI(); return; }
    if (action === 'human-confirm') {
      if (!draft.canCommit) return;
      state.pending = true; draft.pending = true; state.previewId++; state.playing = true; state.singleStep = false; state.humanMenu = false; state.humanView = null;
      sendDecision('human', state.previewId);
      log('Human confirmed: ' + draft.summary); updateUI(); return;
    }
    let changed = false;
    if (action === 'human-clear' && !draft.pending) { draft.reset(timeline.game); state.selectedId = null; changed = true; }
    else if (action.startsWith('unit:')) { state.selectedId = action.slice(5); if (draft.mode !== 'card') draft.mode = 'unit'; changed = draft.selectUnit(state.selectedId); }
    else if (action.startsWith('card:')) changed = draft.chooseCard(action.slice(5));
    else if (action === 'human-clear-card') changed = draft.clearCard();
    else if (action === 'human-switch') changed = draft.setMode('use');
    else if (['human-move', 'human-attack', 'human-hold'].includes(action)) changed = draft.setMode(action.slice(6));
    if (changed) {
      state.unitMenuOpen = !['human-move', 'human-attack', 'human-switch'].includes(action) && draft.mode !== 'card';
      requestPreview();
    }
    refreshHumanView(); updateUI();
  }
  function execute(action) {
    if (network() && ['play', 'step', 'restart'].includes(action)) return;
    if (sharedBoard.following && ['smaller', 'larger', 'raise', 'lower', 'place'].includes(action)) return;
    if (action.startsWith('placement-')) { placementAction(action); return; }
    if (gestures.blocked && !['exit', 'place', 'restart'].includes(action)) return;
    if (placementBlocks() && !['exit', 'place', 'restart'].includes(action)) return;
    if (action.startsWith('human-') || action.startsWith('card:') || action.startsWith('unit:')) { humanAction(action); return; }
    const finished = timeline.game?.status === 'finished' && !timeline.event;
    if (action === 'play' && timeline.game && !finished) { state.playing = !state.playing; state.singleStep = false; state.previous = null; }
    else if (action === 'step' && timeline.game && !state.playing && !finished && !humanTurn()) { state.singleStep = true; state.previous = null; }
    else if (action === 'restart') newMatch();
    else if (action === 'place') {
      if (arPlacement()) { placementAction('placement-find'); return; }
      cancelHands();
      state.recenter = true; state.heightOffset = 0;
      if (!state.session) { state.table.position = [0, 0, 0]; state.table.yaw = 0; state.camera = desktopCamera(); }
    } else if (action === 'smaller' || action === 'larger') {
      cancelHands();
      if (arPlacement()) placement.beginEdit(state.table);
      const scale = M.clamp(state.table.scale + (action === 'larger' ? .1 : -.1), .7, 1.8);
      // Keep the near control rail in front of the viewer as the board grows.
      if (state.session && !arPlacement()) { const delta = (scale - state.table.scale) * .72; state.table.position[0] -= Math.sin(state.table.yaw) * delta; state.table.position[2] -= Math.cos(state.table.yaw) * delta; }
      state.table.scale = scale;
      if (arPlacement()) { placement.edit(state.table); placement.requestCommit(); refreshPlacement(); }
    }
    else if (action === 'raise' || action === 'lower') {
      cancelHands();
      if (arPlacement()) placement.beginEdit(state.table);
      const next = M.clamp(state.heightOffset + (action === 'raise' ? .05 : -.05), -.35, .35);
      delete state.table.matrix;
      state.table.position[1] += next - state.heightOffset; state.heightOffset = next;
      if (arPlacement()) { placement.edit(state.table); placement.requestCommit(); refreshPlacement(); }
    } else if (action === 'exit' && state.session) state.session.end().catch(fail);
    updateUI();
  }
  function select(ray, contact = null) {
    if (!ray || state.error || gestures.blocked) return;
    if (placementBlocks()) {
      const hit = placementPick(ray);
      if (hit?.kind === 'button') { if (!hit.disabled) placementAction(hit.id); }
      else if (sharedBoard.marking) {
        const mark = sharedBoard.touch ? contact && { position: contact } : hit?.mark;
        if (sharedBoard.mark(mark, placement, state.table.scale)) state.placementMenu = false;
        refreshPlacement();
      } else if (!sharedBoard.following && !sharedBoard.awaitingBasis && placement.isSelecting) {
        placement.select(ray); refreshPlacement(); state.placementMenu = false;
      }
      updateUI(); return;
    }
    if (!timeline.shown) return;
    const hit = pick(ray);
    if (!hit) { state.selectedId = null; return; }
    if (hit.disabled) return;
    if (hit.kind === 'button') execute(hit.id);
    else if (hit.kind === 'unit' || hit.kind === 'cell') {
      const aiming = humanTurn() && draft.mode === 'attack';
      // Retargeting changes neither the shooter nor its destination. Retire an
      // outstanding aim check before using the same legal range for the next tap.
      if (aiming && draft.pending && draft.options?.actorId === draft.actorId &&
          draft.options.destination?.x === draft.destination.x && draft.options.destination?.y === draft.destination.y) {
        state.previewId++; draft.pending = false;
      }
      if (hit.kind === 'unit') state.selectedId = hit.id;
      else if (aiming) state.selectedId = null;
      if (humanTurn()) {
        if (hit.kind === 'unit' && hit.id === draft.actorId && !state.unitMenuOpen && !aiming && draft.mode !== 'card') state.unitMenuOpen = true;
        else if (hit.kind === 'unit' ? draft.selectUnit(hit.id) : draft.selectCell(hit.cell)) {
          state.unitMenuOpen = true; requestPreview();
        } else if (aiming && !draft.pending) {
          state.unitMenuOpen = false; state.selectedId = null;
        }
      }
    }
    refreshHumanView();
    updateUI();
  }
  function pick(ray) { return gestures.blocked ? null : placementBlocks() ? placementPick(ray) : M.pick(ray, state.table, timeline.shown, controls(), timeline.event, timeline.progress, { cells: humanTurn(), gaps: draft.mode === 'attack' }); }
  function cancelHands() {
    completedHandActions.clear();
    if (arPlacement() && state.placementView?.phase === 'editing') { placement.cancelEdit(); refreshPlacement(); }
    gestures.cancel(); state.manipulation = { active: gestures.active, blocked: gestures.blocked, phase: gestures.phase, points: null };
    state.previous = null; state.hoverId = null; hoverCell(null);
  }
  function placementButtons() {
    const v = state.placementView || {};
    const scan = ['placement-scan', 'SCAN ROOM', !v.canScan];
    const back = ['placement-back', 'BACK', !!v.blocksGame], exit = ['placement-exit', 'EXIT XR', false];
    const marks = ['placement-marks', 'TWO MARKS', false];
    let actions;
    if (sharedBoard.marking) {
      actions = [
        ['placement-touch', sharedBoard.touch ? 'USE RAY' : 'USE TOUCH', false],
        ['placement-marks', 'RESTART A', false], ['placement-cancel', 'CANCEL', false], exit
      ];
    } else if (sharedBoard.following) {
      actions = [marks, scan, ['placement-local', 'LOCAL ONLY', false], exit];
      if (!v.blocksGame) actions.splice(1, 1, back);
    } else {
      actions = [
        ['placement-find', 'FIND TABLE', false], scan,
        ['placement-manual', 'MANUAL', false], ['placement-save', 'SAVE POSITION', !v.canSave],
        ['placement-retry', 'RETRY SAVED', !v.canRetry], ['placement-forget', 'FORGET SAVED', !v.canForget],
        back, exit
      ];
      if (sharedBoard.active) {
        actions[3] = sharedBoard.host ? marks : ['placement-follow', 'FOLLOW HOST', false];
        actions[5] = ['placement-info', 'SESSION ONLY', true];
        if (sharedBoard.awaitingBasis) actions = [marks, scan, ['placement-info', 'WAITING', true], exit];
      }
    }
    return actions.map(([id, label, disabled], i) => ({ id, label, disabled, contextual: true,
      x: (i % 4 - 1.5) * .26, z: .59 + Math.floor(i / 4) * .11, width: .24, depth: .085 }));
  }
  function placementPick(ray) {
    const button = state.placementPanel ? M.pick(ray, state.placementPanel, null, placementButtons()) : null;
    if (sharedBoard.marking) {
      const mark = !sharedBoard.touch && ArenaXRSurfaces.pick(ray, placement.candidates, .7);
      if (button && (!mark || button.distance <= mark.distance)) return button;
      return mark ? { kind: 'mark', mark, point: mark.position, distance: mark.distance } : null;
    }
    if (sharedBoard.following || sharedBoard.awaitingBasis) return button;
    const surface = placement.isSelecting ? placement.aim(ray) : null;
    refreshPlacement();
    if (button && (!surface || button.distance <= surface.distance)) return button;
    return surface ? { kind: 'surface', point: surface.position, distance: surface.distance, disabled: !surface.valid } : null;
  }
  function placementAction(action) {
    if (!arPlacement()) return;
    const capability = { 'placement-scan': 'canScan', 'placement-save': 'canSave', 'placement-retry': 'canRetry', 'placement-forget': 'canForget' }[action];
    if (capability && !state.placementView?.[capability]) return;
    if (action === 'placement-exit') { state.session.end().catch(fail); return; }
    if (sharedBoard.following && ['placement-find', 'placement-manual', 'placement-save', 'placement-retry', 'placement-forget'].includes(action)) return;
    if (sharedBoard.active && action === 'placement-forget') return;
    cancelHands();
    if (sharedBoard.active && action === 'placement-marks') {
      sharedBoard.startMarks(placement.candidates); state.placementMenu = false;
    } else if (sharedBoard.marking && action === 'placement-touch') {
      sharedBoard.touch = !sharedBoard.touch; sharedBoard.feedback = ''; sharedBoard.first = null;
    } else if (sharedBoard.marking && action === 'placement-cancel') {
      sharedBoard.cancelMarks(); state.placementMenu = false;
    } else if (sharedBoard.active && !sharedBoard.host && ['placement-follow', 'placement-local'].includes(action)) {
      sharedBoard.chooseLocal(action === 'placement-local');
      placement.reselect(); state.placementMenu = false;
    } else if (action === 'placement-menu') { state.placementMenu = true; state.placementPanel = null; }
    else if (action === 'placement-back') { if (!state.placementView?.blocksGame) state.placementMenu = false; }
    else if (action === 'placement-find') { placement.reselect(); state.placementMenu = false; state.placementPanel = null; }
    else if (action === 'placement-scan') placement.scanRoom();
    else if (action === 'placement-retry') { placement.retrySaved(); state.placementMenu = false; }
    else if (action === 'placement-forget') placement.forget();
    else if (action === 'placement-manual' && state.lastViewer) {
      placement.useManual(M.placement(state.lastViewer, state.floor, state.table.scale)); state.placementMenu = false;
    } else if (action === 'placement-save') {
      placement.beginEdit(state.table); placement.edit(state.table); placement.requestCommit(); state.placementMenu = false;
    }
    refreshPlacement(); state.previous = null; updateUI();
  }
  function gestureLabel() {
    if (sharedBoard.following) return 'Following the host. Only the host can adjust this arena.';
    if (gestures.phase === 'active') return 'Arena grabbed: move, turn or spread your hands. Release to place.';
    if (gestures.phase === 'arming') return 'Hold both pinches to grab the arena.';
    if (gestures.phase === 'release') return 'Release both pinches, then start a fresh pinch to select.';
    return 'Two hands: pinch and hold to move, turn or resize.';
  }
  function hoverCell(cell) {
    if (state.hoverCell?.x === cell?.x && state.hoverCell?.y === cell?.y) return;
    state.hoverCell = cell || null; refreshHumanView();
    if (!state.session && humanTurn() && draft.mode === 'move') updateTactics();
  }
  function recordTurn(event) {
    if (event.player === draft.player || !state.recap) state.recap = { dealt: 0, taken: 0, scores: new Map(), opening: event.player !== draft.player };
    const recap = state.recap;
    for (const hit of event.hits) {
      const ally = event.before.units.find(unit => unit.id === hit.unitId)?.player === draft.player;
      if (ally) recap.taken += hit.damage;
      else if (event.player === draft.player) recap.dealt += hit.damage;
    }
    for (const player of event.after.players) {
      const delta = player.score - event.before.players.find(p => p.id === player.id).score;
      if (delta) recap.scores.set(player.id, (recap.scores.get(player.id) || 0) + delta);
    }
  }
  function lastRound() {
    if (!state.recap) return '';
    const { dealt, taken, scores } = state.recap;
    const parts = [`Dealt ${dealt}`, `Took ${taken}`];
    for (const [id, points] of scores) parts.push(NAMES[id - 1] + ' +' + points);
    return parts.join(' · ');
  }
  function roundText(game) {
    return game.overtimeRound ? `OVERTIME ${game.overtimeRound}/${game.overtimeLimit}` : `ROUND ${game.round}/${game.maxRounds}`;
  }
  function matchText(game) {
    if (disconnected) return 'ROOM / RECONNECTING';
    if (room?.phase === 'lobby') return 'ROOM / WAITING IN LOBBY';
    if (!game) return state.pending ? 'Generating arena…' : 'Preparing renderer…';
    if (game.status === 'finished') return `${game.winner === null ? 'DRAW' : NAMES[game.winner - 1] + ' WINS'} / ${game.endReason}`;
    if (humanTurn()) return `${roundText(game)} / TURN ${game.turn + 1} / YOUR TURN - ${localSquad()}`;
    if (network()) return `${roundText(game)} / ${NAMES[(timeline.event?.player || game.activePlayer) - 1]} TURN / YOU - ${localSquad()}`;
    return `${roundText(game)} / TURN ${game.turn + 1} / ${state.pending ? 'AI PLANNING' : state.playing ? 'LIVE' : state.singleStep ? 'ONE TURN' : 'PAUSED'}`;
  }
  function unitText(game) {
    const unit = game?.units.find(u => u.id === state.selectedId);
    if (!unit) return 'Aim at a machine to inspect it.';
    const role = BattleEngine.CLASSES[unit.type];
    return `${NAMES[unit.player - 1]} ${role.name.toUpperCase()} / ${unit.hp}/${role.maxHp} HP / MOVE ${role.move} / RANGE ${role.minRange}-${role.maxRange}${unit.alive ? '' : ' / OFFLINE'}`;
  }
  function statusLines() {
    const game = timeline.shown;
    if (!game) return ['VECTOR ARENA', network() ? 'LOBBY / WAITING FOR HOST' : 'PREPARING AI MATCH'];
    if (gestures.blocked) return ['ARENA ' + (gestures.active ? 'GRABBED' : 'GESTURE'), gestureLabel(), 'MOVE BOTH HANDS / TURN / SPREAD TO RESIZE', 'RELEASE BOTH BEFORE SELECTING ACTIONS', `${state.table.scale.toFixed(1)} M TABLE / LEVEL ROTATION`];
    if (humanTurn()) {
      const actor = draft.actor, skillTarget = game.units.find(unit => unit.id === draft.skill?.targetId);
      const coord = cell => `${cell.x + 1},${cell.y + 1}`;
      const action = draft.action === 'fire' ? draft.target ? 'AIM ' + coord(draft.target) : 'CHOOSE TARGET' : draft.action === 'use' ? 'BRIDGE SWITCH' : 'NO ATTACK';
      const points = game.players.map(p => NAMES[p.id - 1] + ' ' + p.score).join('  ');
      const attack = draft.preview?.attack;
      const skill = draft.skill ? `${BattleEngine.SKILLS[draft.skill.type].name} > ${BattleEngine.CLASSES[skillTarget.type].name} BEFORE MOVE` : 'OPTIONAL CARD FIRST / NONE QUEUED';
      const move = draft.moveInfo(state.hoverCell);
      const hint = draft.instruction.replace('4–10', '4-10');
      const line = value => value.replaceAll('→', '>').replaceAll('·', '/').slice(0, 62);
      const forecast = attack && draft.forecast.split('\n')[0];
      const more = attack?.hits.length > 1 ? ' +' + (attack.hits.length - 1) + ' MORE' : '';
      return [matchText(game), line(hint),
        attack ? line(forecast + more) : move ? line(move) : actor ? `${BattleEngine.CLASSES[actor.type].name} / TO ${coord(draft.destination)} / ${action}` : `SELECT A ${localSquad()} MACHINE`,
        line(draft.radii || (!actor && !draft.skill && lastRound()) || skill),
        points + '  /  ' + (game.relay.contested ? 'CONTESTED' : game.relay.controller ? 'RELAY ' + NAMES[game.relay.controller - 1] : 'RELAY OPEN')];
    }
    return [matchText(game), game.players.map(p => `${NAMES[p.id - 1]} ${p.score}`).join('   '),
      `RELAY ${game.relay.contested ? 'CONTESTED' : game.relay.controller ? NAMES[game.relay.controller - 1] : 'OPEN'} / +${game.relay.points} PT`,
      state.selectedId ? unitText(game) : timeline.progress >= .8 ? timeline.event?.feedback?.title?.toUpperCase() || 'TURN COMPLETE' : 'AIM + PINCH OR TRIGGER TO SELECT', state.performanceLabel];
  }
  function metrics() {
    const intervals = state.intervals, mean = intervals.reduce((a, b) => a + b, 0) / (intervals.length || 1);
    const sorted = [...intervals].sort((a, b) => a - b);
    return { frameCount: state.frames, fps: mean ? Number((1000 / mean).toFixed(1)) : null,
      frameIntervalP95Ms: sorted.length ? Number(sorted[Math.floor((sorted.length - 1) * .95)].toFixed(2)) : null,
      segments: renderer?.stats?.segments || 0, drawCallsPerEye: renderer?.stats?.drawCalls || 0, lastAIPlanningMs: Number(state.planningMs.toFixed(2)) };
  }
  function antialiasLabel() {
    const enabled = state.session ? state.xrRendering?.antialias : state.desktopAntialias;
    return enabled === true ? 'AA ON' : enabled === false ? 'AA UNAVAILABLE' : 'AA REQUESTED';
  }
  function choices(containerId, items) {
    const nodes = items.map(item => {
      const key = containerId + ':' + item.id;
      let button = choiceNodes.get(key);
      if (!button) {
        button = document.createElement('button'); button.type = 'button';
        button.addEventListener('click', () => execute(item.id)); choiceNodes.set(key, button);
      }
      if (window.ArenaUI) window.ArenaUI.choice(button, item);
      else button.textContent = item.label;
      button.disabled = item.disabled; button.setAttribute('aria-pressed', String(!!item.active));
      return button;
    });
    const key = items.map(item => item.id).join('|');
    if (choiceKeys.get(containerId) !== key) { $(containerId).replaceChildren(...nodes); choiceKeys.set(containerId, key); }
  }
  function updateTactics() {
    const active = humanTurn() && !placementBlocks() && !gestures.blocked;
    const attack = active && draft.preview?.attack;
    const move = active && draft.moveInfo(state.hoverCell);
    const recap = active && !draft.actor && !draft.skill && !draft.cardId && lastRound();
    const label = attack ? (attack.uncertain ? 'Estimated hit' : 'Attack preview') : move ? 'Move' : recap ? state.recap.opening ? 'Opening moves' : 'Last round' : '';
    const panel = $('tactical-panel');
    panel.hidden = !label;
    if (!label) return;
    panel.setAttribute('data-tone', attack?.friendlyRiskIds.length ? 'risk' : attack?.uncertain ? 'estimate' : 'standard');
    text('tactical-label', label);
    text('tactical-detail', attack ? draft.forecast : move || recap);
    text('tactical-radii', attack ? draft.radii : '');
    $('move-key').hidden = !move;
  }
  function updateHumanUI(game) {
    const active = humanTurn(), editable = active && !draft.pending && !gestures.blocked && !placementBlocks();
    const alive = game?.units.some(unit => unit.alive && unit.player === draft.player);
    const opponent = room?.players.find(p => p.id === (timeline.event?.player || game?.activePlayer));
    const waiting = room?.phase === 'lobby' ? 'Waiting for the host. Open the room to see the lobby.' :
      opponent && !opponent.ai ? `Waiting for ${opponent.name} (${NAMES[opponent.id - 1]}).` :
      'AI turn. You can inspect machines while you wait.';
    let status = waiting;
    if (disconnected) status = 'Reconnecting to the host…';
    else if (placementBlocks()) status = state.placementView?.message || 'Choose an arena placement before playing.';
    else if (gestures.blocked) status = gestureLabel();
    else if (active) status = draft.instruction;
    else if (timeline.event?.player === draft.player) status = 'Your plan is executing. Card, then movement, then action.';
    else if (!game && !network()) status = 'Preparing your squad…';
    else if (game?.status === 'finished') status = 'Match complete.';
    else if (game && !alive) status = 'Your squad is eliminated';
    text('human-status', status);
    text('human-summary', active ? draft.summary : 'One optional skill card, then one machine activation per squad turn.');
    const hand = game?.players.find(player => player.id === draft.player)?.hand || [];
    choices('human-cards', hand.map(card => ({ id: 'card:' + card.id, type: card.type, label: `${BattleEngine.SKILLS[card.type].name}${draft.skill?.cardId === card.id && active ? ' · queued' : ''}`,
      disabled: !editable || !draft.options?.cards.find(option => option.id === card.id)?.targetIds.length, active: active && (draft.cardId === card.id || draft.skill?.cardId === card.id) })));
    choices('human-units', (game?.units.filter(unit => unit.player === draft.player) || []).map(unit => ({ id: 'unit:' + unit.id, unit, type: unit.type, state: [unit.shield, unit.overcharge].join('/'),
      label: `${BattleEngine.CLASSES[unit.type].name} · ${unit.alive ? unit.hp + ' HP' : 'offline'}`, disabled: !editable || !unit.alive,
      active: active && draft.actorId === unit.id })));
    for (const action of ['move', 'attack', 'hold', 'switch']) {
      $('human-' + action).disabled = !editable || !draft.actor;
      $('human-' + action).setAttribute('aria-pressed', String(active && draft.mode === (action === 'switch' ? 'use' : action)));
    }
    $('human-switch').hidden = !active || !draft.options?.switches.length;
    $('human-confirm').disabled = !editable || !draft.canCommit;
    $('human-clear').disabled = !editable;
    updateTactics();
  }
  function updateUI() {
    const game = timeline.shown, busy = !timeline.game || !!state.error;
    text('match-status', matchText(game)); text('unit-status', unitText(game));
    for (const id of ['play-toggle', 'step-turn', 'restart-match', 'speed']) $(id).hidden = network();
    text('play-toggle', state.playing ? 'Pause AI' : 'Run AI');
    $('play-toggle').disabled = busy || (timeline.game?.status === 'finished' && !timeline.event);
    $('step-turn').disabled = busy || humanTurn() || state.playing || state.singleStep || (timeline.game?.status === 'finished' && !timeline.event);
    $('exit-xr').disabled = !state.session;
    const m = metrics();
    state.performanceLabel = `${m.fps || '--'} FPS / ${m.segments} LINES / ${antialiasLabel()}${state.session ? ' / ' + state.inputs.toUpperCase() : ''}`;
    text('perf-status', `${m.fps || '—'} fps · ${m.segments.toLocaleString()} lines · ${m.drawCallsPerEye} draws/eye · ${antialiasLabel()}`);
    text('input-status', state.session ? state.inputs : 'Desktop · drag to orbit, scroll to zoom');
    text('gesture-status', gestureLabel());
    const pv = state.placementView, ar = arPlacement();
    text('placement-status', ar ? pv?.message || 'Preparing room placement…' : 'Enter passthrough to choose a detected table or restore your saved placement.');
    $('xr-shared').hidden = !sharedMatch();
    $('xr-general').hidden = $('xr-gesture-help').hidden = !!sharedMatch();
    if (sharedMatch()) text('xr-shared-role', room.host === draft.player ?
      'Enter passthrough and place the board. Move, turn or resize it for everyone with two pinches.' :
      'Enter passthrough. Once both headsets recognize the same space, your arena follows the host.');
    text('placement-mode', ar ? `${pv?.phase || 'starting'}${pv?.saved ? ' · saved on this headset' : ' · not saved'}` : 'Desktop / VR use manual placement');
    $('find-table').disabled = !ar; $('scan-room').disabled = !ar || !pv?.canScan;
    $('manual-placement').disabled = !ar || !state.lastViewer; $('save-placement').disabled = !ar || !pv?.canSave;
    $('retry-placement').disabled = !ar || !pv?.canRetry; $('forget-placement').disabled = !ar || !pv?.canForget;
    text('session-status', state.session ? `${state.mode === 'immersive-ar' ? 'PASSTHROUGH' : 'VR'} / ${state.floor ? 'FLOOR SPACE' : 'LOCAL SPACE'} / ${state.table.scale.toFixed(1)} m table` : `DESKTOP PREVIEW / ${state.table.scale.toFixed(1)} m table`);
    text('support-hands', state.session ? state.inputs : 'Requested on entry · controllers supported');
    for (const mode of ['ar', 'vr']) $(mode === 'ar' ? 'enter-ar' : 'enter-vr').disabled = !state.capabilities[mode] || !!state.session || state.entering || !renderer || state.lost;
    updateHumanUI(game);
    if (room?.phase === 'lobby') text('turn-title', 'Match lobby');
    if (!game || state.session) return;
    const playing = timeline.event?.player || game.activePlayer || 1, finished = game.status === 'finished' && !timeline.event;
    window.ArenaUI?.update(game, playing, state.settings, true, draft.player, room?.players);
    $('turn-title').style.color = ['#54f5e0','var(--coral)','var(--lime)','var(--violet)'][playing - 1] || 'var(--text)';
    text('turn-title', finished ? 'Match complete' : humanTurn() ? 'Your turn' : playing === draft.player ? 'Your move' : NAMES[playing - 1][0] + NAMES[playing - 1].slice(1).toLowerCase() + ' turn');
    text('turn-index', 'Turn ' + String(timeline.event ? timeline.event.before.turn + 1 : game.turn + (finished ? 0 : 1)).padStart(2, '0'));
    const selectedUnit = game.units.find(unit => unit.id === (timeline.event?.actorId || state.selectedId));
    text('tactic-name', selectedUnit ? BattleEngine.CLASSES[selectedUnit.type].name : 'Capture the relay');
    text('tactic-detail', selectedUnit ? BattleEngine.CLASSES[selectedUnit.type].description : 'Hold the gold center alone at round end for ' + game.relay.points + (game.relay.points === 1 ? ' point.' : ' points.'));
    text('squad-count', game.units.filter(unit => unit.player === draft.player && unit.alive).length + ' / 3 online');
    text('hand-count', game.players[draft.player - 1].hand.length + ' / ' + BattleEngine.HAND_LIMIT);
    text('match-seed', state.settings.seed);
    text('squad-info', game.players.length + ' squads');
    $('empty-cards').hidden = !!game.players[draft.player - 1].hand.length;
    $('unit-status').hidden = !state.selectedId;
    $('human-summary').hidden = !humanTurn() || (!draft.actor && !draft.skill);
    $('result').hidden = !finished;
    if (finished) {
      text('result-title', game.winner === draft.player ? 'Victory' : game.winner ? NAMES[game.winner - 1] + ' wins' : 'Draw');
      text('result-detail', game.turn + ' turns · ' + game.stats.kills + ' knockouts');
    }
    if (!disconnected && timeline.event && timeline.progress >= .8) text('human-status', timeline.event.feedback.title + '. ' + timeline.event.feedback.detail);
    if (finished) {
      text('play-again', network() ? 'Open room' : 'Play again');
      text('human-status', network() ? 'Open the room to play again or leave.' : 'Choose Play again for a rematch.');
    }
  }
  function advance(time, visible) {
    const delta = state.previous === null ? 0 : time - state.previous; state.previous = time;
    if (visible && delta > 0 && delta < 250) { state.intervals.push(delta); if (state.intervals.length > 180) state.intervals.shift(); state.frames++; }
    if (visible && !state.error && !gestures.blocked && !placementBlocks()) {
      const prior = timeline.event;
      const speed = network() ? (queuedTurns.length > 1 ? 2 : 1) : Number($('speed').value);
      timeline.advance(delta, network() || state.playing || state.singleStep, speed);
      if (prior && !timeline.event) {
        recordTurn(prior); state.singleStep = false;
        if (timeline.game.status === 'finished') state.playing = false;
        if (network()) nextNetworkEvent();
        syncHumanTurn();
      }
      if (!network() && (state.playing || state.singleStep) && !timeline.event && !state.pending && timeline.game?.status === 'running' && timeline.game.activePlayer !== 1) {
        state.pending = true; worker.postMessage({ type: 'turn', id: state.matchId, expectedTurn: timeline.game.turn });
      }
    }
    if (!visible || gestures.blocked || placementBlocks()) state.previous = null;
    if (time - state.uiTime > 250) { updateUI(); state.uiTime = time; }
  }
  function scene(time) {
    const pv = arPlacement() ? state.placementView : null;
    const panelVisible = placementBlocks() && !gestures.blocked && pv?.phase !== 'editing' && state.placementPanel;
    return { desktop: !state.session, railTurns: sharedBoard.railTurns, viewerLocal: viewerLocal(), pixelRatio: canvas.width / canvas.clientWidth || 1, game: timeline.shown, event: timeline.event, progress: timeline.progress, selectedId: state.selectedId,
      buttons: controls(), hoverId: state.hoverId, statusLines: statusLines(), human: state.humanView,
      tableVisible: pv ? !!pv.tableVisible : true,
      placement: pv && { ...pv,
        candidates: sharedBoard.marking && !sharedBoard.touch ? placement.candidates : placement.isSelecting ? pv.candidates : [],
        hover: placement.isSelecting ? pv.hover : null },
      worldPanel: panelVisible ? { matrix: M.tableMatrix(state.placementPanel), buttons: placementButtons(), statusLines: placementLines() } : null,
      manipulation: state.manipulation, rays: state.rays, hands: state.hands, time };
  }
  function placementLines() {
    const v = state.placementView || {}, h = v.hover;
    if (sharedBoard.marking) {
      const distance = room?.tablePose?.marks?.distance;
      return [sharedBoard.first ? 'STEP 2 / MARK B' : 'STEP 1 / MARK A', v.message,
        sharedBoard.touch ? 'TOUCH MARK WITH INDEX TIP AND PINCH / OR USE GRIP' : 'POINT AT MARK ON TABLE AND PINCH OR PRESS TRIGGER',
        'A IS THE CENTER / B POINTS TO THE CYAN SIDE',
        distance ? 'HOST MARKS ARE ' + Math.round(distance * 100) + ' CM APART' : 'USE THE SAME TWO MARKS AT LEAST 20 CM APART'];
    }
    if (sharedBoard.following || sharedBoard.awaitingBasis) return [
      sharedBoard.host ? 'SAME TABLE / HOST' : 'SAME TABLE / FOLLOW HOST', v.message,
      sharedBoard.host ? 'WAIT FOR SHARED SPACE OR CHOOSE TWO MARKS' : 'NO MATCH? ASK THE HOST TO USE TWO MARKS',
      'MARK A AT CENTER AND B TOWARD CYAN', 'USE THE SAME TWO POINTS ON EVERY HEADSET'];
    if (sharedBoard.host) return ['SAME TABLE / HOST', v.message,
      h ? h.valid ? 'PINCH TO PLACE / ' + h.scale.toFixed(2) + ' M' : h.reason : 'PLACE ON A DETECTED TABLE OR CHOOSE MANUAL',
      'GUESTS FOLLOW YOUR MOVES AND RESIZING', 'GUESTS CANNOT ALIGN? CHOOSE TWO MARKS'];
    return ['TABLE PLACEMENT / ' + (v.phase || 'starting'), v.message || 'Looking for room surfaces...',
      h ? h.valid ? `${h.candidate.label} / ${h.scale.toFixed(2)} M / PINCH TO PLACE` : h.reason : `${v.candidates?.length || 0} SURFACES / AIM AT A TABLE`,
      v.saved ? 'SAVED FOR THIS HEADSET AND BROWSER' : 'SAVE STATUS SHOWN AFTER PLACEMENT', 'SCAN ROOM IF YOUR TABLE IS NOT OUTLINED'];
  }
  function makePlacementPanel(viewer) {
    const panel = M.placement(viewer, false, .65), c = Math.cos(panel.yaw), s = Math.sin(panel.yaw);
    panel.position = [viewer[12] - s * 1.3 + c * .55, viewer[13] - .4, viewer[14] - c * 1.3 - s * .55];
    return panel;
  }
  function camera() {
    const c = state.camera, aspect = canvas.width / canvas.height || 1;
    const distance = c.distance * Math.max(2.58, 3.65 / aspect);
    const target = [0, -.09, 0];
    return { eye: [Math.sin(c.yaw) * Math.cos(c.pitch) * distance, target[1] + Math.sin(c.pitch) * distance, Math.cos(c.yaw) * Math.cos(c.pitch) * distance], target };
  }
  function desktopFrame(time) {
    state.desktopFrame = null;
    if (state.session || state.entering || state.lost || document.hidden) return;
    try {
      advance(time, true);
      const ratio = Math.min(devicePixelRatio || 1, 1.5), rect = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.round(rect.width * ratio)), height = Math.max(1, Math.round(rect.height * ratio));
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, width, height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      const c = camera(), vp = M.multiply(M.perspective(DESKTOP_FOV, width / height), M.lookAt(c.eye, c.target));
      const model = M.tableMatrix(state.table);
      renderer.update(scene(time)); renderer.draw(vp, model);
      window.ArenaUI?.menu(draft, humanTurn(), state.unitMenuOpen, M.multiply(vp, model), rect, execute);
    } catch (error) { fail(error); return; }
    startDesktop();
  }
  function startDesktop() { if (!state.desktopFrame && !state.session && !state.entering && !state.lost && !document.hidden && renderer) state.desktopFrame = requestAnimationFrame(desktopFrame); }
  function stopDesktop() { if (state.desktopFrame) cancelAnimationFrame(state.desktopFrame); state.desktopFrame = null; state.previous = null; }
  function physicalPoint(frame, input) {
    const tip = input.hand?.get?.('index-finger-tip');
    const pose = tip ? frame?.getJointPose?.(tip, state.space) :
      input.gripSpace ? frame?.getPose(input.gripSpace, state.space) : null;
    const transform = pose?.transform, p = transform?.position;
    const point = p ? [p.x, p.y, p.z] : transform?.matrix && Array.from(transform.matrix.slice(12, 15));
    return point?.length === 3 && point.every(Number.isFinite) ? point : null;
  }
  function trackedInput(frame, time) {
    state.rays = []; state.hands = []; state.hoverId = null;
    const samples = [], inputs = Array.from(state.session.inputSources);
    let pointedCell = null, pointedSurfaceRay = null, pointedMark = null;
    let handCount = 0, controllerCount = 0;
    for (const input of inputs) {
      if (input.hand) handCount++; else controllerCount++;
      if (input.hand) {
        const points = [], links = [], indices = new Map();
        for (const [name, joint] of input.hand.entries()) {
          const jointPose = frame.getJointPose(joint, state.space);
          if (!jointPose) continue;
          const p = jointPose.transform.position;
          if (![p.x, p.y, p.z].every(Number.isFinite)) continue;
          indices.set(name, points.length); points.push([p.x, p.y, p.z]);
        }
        for (const finger of ['thumb', 'index-finger', 'middle-finger', 'ring-finger', 'pinky-finger']) {
          const names = finger === 'thumb' ? ['wrist', 'thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip'] : ['wrist', `${finger}-metacarpal`, `${finger}-phalanx-proximal`, `${finger}-phalanx-intermediate`, `${finger}-phalanx-distal`, `${finger}-tip`];
          for (let i = 1; i < names.length; i++) if (indices.has(names[i - 1]) && indices.has(names[i])) links.push([indices.get(names[i - 1]), indices.get(names[i])]);
        }
        state.hands.push({ points, links });
        const thumb = points[indices.get('thumb-tip')], index = points[indices.get('index-finger-tip')];
        samples.push({ source: input, position: thumb && index ? thumb.map((value, i) => (value + index[i]) / 2) : null });
      }
    }
    if (!canGrabArena() && (gestures.active || gestures.phase === 'arming')) cancelHands();
    const wasActive = gestures.active;
    state.manipulation = gestures.update(samples, state.table, time);
    if (wasActive && !gestures.active && arPlacement()) { placement.cancelEdit(); refreshPlacement(); }
    if (state.manipulation.active && !wasActive && arPlacement()) { placement.beginEdit(state.table); refreshPlacement(); }
    if (state.manipulation.table) {
      state.table = state.manipulation.table;
      if (arPlacement()) { placement.edit(state.table); refreshPlacement(); }
    }
    state.manipulation.label = gestures.active ? 'MOVE / TURN / SCALE' : gestures.blocked ? 'RELEASE BOTH' : '';
    if (!gestures.blocked) for (const input of inputs) {
      const pose = frame.getPose(input.targetRaySpace, state.space);
      if (!pose) continue;
      const ray = M.rayFromMatrix(pose.transform.matrix), hit = pick(ray);
      const end = hit?.point || ray.origin.map((v, i) => v + ray.direction[i] * 2);
      state.rays.push({ origin: ray.origin, end, color: hit && !hit.disabled ? [.95, .95, .8] : [.3, .65, .65] });
      if (hit?.kind === 'button' && !hit.disabled) state.hoverId = hit.id;
      if (hit?.kind === 'cell') pointedCell = hit.cell;
      if (hit?.kind === 'surface') pointedSurfaceRay = ray;
      if (sharedBoard.marking && hit?.kind !== 'button') {
        const mark = sharedBoard.touch ? physicalPoint(frame, input) : hit?.mark?.position;
        if (mark) pointedMark = mark;
      }
    }
    if (sharedBoard.marking) { sharedBoard.hover = pointedMark; refreshPlacement(); }
    else if (arPlacement() && placement.isSelecting && !sharedBoard.following && !sharedBoard.awaitingBasis) {
      placement.aim(pointedSurfaceRay); refreshPlacement();
    }
    state.inputs = `${handCount} tracked hand${handCount === 1 ? '' : 's'} · ${controllerCount} controller${controllerCount === 1 ? '' : 's'}`;
    hoverCell(pointedCell);
  }
  function xrFrame(time, frame) {
    const session = state.session;
    if (!session || frame.session !== session) return;
    state.xrFrame = session.requestAnimationFrame(xrFrame);
    try {
      if (state.lost || session.visibilityState !== 'visible') { cancelHands(); sharedBoard.suspend(); return; }
      const pose = frame.getViewerPose(state.space);
      if (!pose) { cancelHands(); sharedBoard.suspend(); return; }
      state.lastViewer = pose.transform.matrix;
      if (arPlacement()) {
        if (!state.placementPanel) state.placementPanel = makePlacementPanel(state.lastViewer);
        const base = placement.update(frame, { viewerMatrix: state.lastViewer, time });
        state.placementView = sharedBoard.update(frame, time, base, !disconnected);
        if (state.placementView.table) state.table = state.placementView.table;
        state.placed = !!state.placementView.tableVisible;
        if (sharedBoard.active && state.placed && !gestures.pressed().length) sharedBoard.railTurns = sharedBoard.orient(viewerLocal());
      } else if (!state.placed || state.recenter) {
        state.table = M.placement(state.lastViewer, state.floor, state.table.scale, state.heightOffset);
        state.placed = true; state.recenter = false;
      }
      trackedInput(frame, time); advance(time, true); renderer.update(scene(time));
      const layer = session.renderState.baseLayer;
      gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
      gl.clearColor(0, 0, 0, state.mode === 'immersive-ar' ? 0 : 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      for (const view of pose.views) {
        const viewport = layer.getViewport(view); if (!viewport) continue;
        gl.viewport(viewport.x, viewport.y, viewport.width, viewport.height);
        renderer.draw(M.multiply(view.projectionMatrix, view.transform.inverse.matrix), M.tableMatrix(state.table), viewport);
      }
    } catch (error) { fail(error); }
  }
  function endSession(session) {
    if (state.session !== session) return;
    state.lastSession = { mode: state.mode, referenceSpace: state.floor ? 'local-floor' : 'local', inputs: state.inputs, metrics: metrics(), rendering: state.xrRendering, placement: placement.diagnostics() };
    if (sharedBoard.host && sharedMatch()) lobby.client.setTablePose(null).catch(() => {});
    sharedBoard.end();
    placement.end(); state.placementView = null; state.placementPanel = null; state.placementMenu = false; completedHandActions.clear();
    if (state.xrFrame !== null) session.cancelAnimationFrame(state.xrFrame);
    state.session = null; state.space = null; state.xrFrame = null; state.mode = null; state.placed = false; state.xrRendering = null;
    gestures.reset(); state.manipulation = null;
    state.rays = []; state.hands = []; state.hoverId = null; state.previous = null; state.intervals = [];
    state.playing = network(); state.singleStep = false; state.heightOffset = 0;
    state.table = { position: [0, 0, 0], yaw: 0, scale: state.table.scale };
    text('xr-status', network() ? 'Your match continues on this screen.' : 'Headset session ended. Desktop preview is paused.'); log('XR session ended.'); updateUI(); startDesktop();
  }
  async function enter(mode) {
    if (state.entering || state.session || !renderer) return;
    state.entering = true; stopDesktop(); updateUI();
    let session;
    try {
      // This call must stay inside the original button activation, before any await.
      session = await navigator.xr.requestSession(mode, { optionalFeatures: mode === 'immersive-ar' ? ['local-floor', 'hand-tracking', 'plane-detection', 'anchors', ...(sharedMatch() ? ['shared'] : [])] : ['local-floor', 'hand-tracking'] });
      gestures.reset(); state.manipulation = null;
      state.session = session; state.mode = mode;
      session.addEventListener('end', () => endSession(session), { once: true });
      await gl.makeXRCompatible();
      state.desktopAntialias = gl.getContextAttributes()?.antialias ?? null;
      if (state.session !== session) throw new Error('Headset session ended during initialization.');
      renderer.dispose(); renderer = new ArenaXRRenderer(gl); state.lost = false;
      const layer = new XRWebGLLayer(session, gl, { alpha: true, antialias: true, depth: true, framebufferScaleFactor: 1 });
      if ('fixedFoveation' in layer) layer.fixedFoveation = 0;
      state.xrRendering = { antialiasRequested: true, antialias: layer.antialias ?? null, framebufferScaleFactor: 1,
        fixedFoveation: layer.fixedFoveation ?? null, framebufferWidth: layer.framebufferWidth, framebufferHeight: layer.framebufferHeight };
      session.updateRenderState({ baseLayer: layer, depthNear: .02, depthFar: 20 });
      try { state.space = await session.requestReferenceSpace('local-floor'); state.floor = true; }
      catch (_) { state.space = await session.requestReferenceSpace('local'); state.floor = false; }
      if (state.session !== session) throw new Error('Headset session ended during initialization.');
      beginPlacement();
      state.space.addEventListener('reset', () => { if (session === state.session) { cancelHands(); state.placementPanel = null; if (arPlacement()) { sharedBoard.resetLocal(); placement.referenceReset(); refreshPlacement(); } else state.recenter = true; } });
      session.addEventListener('visibilitychange', () => { if (session !== state.session) return; state.previous = null; if (session.visibilityState !== 'visible') { cancelHands(); sharedBoard.suspend(); } });
      session.addEventListener('inputsourceschange', event => { if (session !== state.session) return; for (const source of event.removed || []) if (source.hand) { cancelHands(); gestures.remove(source); completedHandActions.delete(source); } });
      const markStarts = new WeakMap();
      session.addEventListener('selectstart', event => {
        if (session !== state.session || session.visibilityState !== 'visible' || (!state.placed && !arPlacement()) || !event.inputSource.hand) return;
        if (sharedBoard.marking && sharedBoard.touch) {
          markStarts.set(event.inputSource, physicalPoint(event.frame, event.inputSource));
        }
        gestures.start(event.inputSource);
        if (gestures.blocked) { state.previous = null; state.hoverId = null; }
      });
      session.addEventListener('selectend', event => {
        if (session !== state.session || !event.inputSource.hand) return;
        markStarts.delete(event.inputSource);
        const wasActive = gestures.active, deliberate = completedHandActions.delete(event.inputSource);
        gestures.end(event.inputSource);
        if (wasActive && arPlacement()) { if (deliberate) placement.requestCommit(); else placement.cancelEdit(); refreshPlacement(); }
      });
      session.addEventListener('select', event => {
        if (session !== state.session || session.visibilityState !== 'visible' || (!state.placed && !arPlacement())) return;
        if (event.inputSource.hand && gestures.active && arPlacement()) completedHandActions.add(event.inputSource);
        if (event.inputSource.hand && !gestures.canSelect(event.inputSource)) return;
        const pose = event.frame.getPose(event.inputSource.targetRaySpace, state.space);
        const contact = sharedBoard.marking && sharedBoard.touch ?
          markStarts.get(event.inputSource) || physicalPoint(event.frame, event.inputSource) : null;
        if (pose) select(M.rayFromMatrix(pose.transform.matrix), contact);
      });
      if (session.supportedFrameRates && Array.from(session.supportedFrameRates).includes(72) && session.updateTargetFrameRate)
        session.updateTargetFrameRate(72).catch(() => log('Preferred 72 Hz unavailable; using browser rate.'));
      state.placed = false; state.previous = null; state.frames = 0; state.intervals = []; state.entering = false;
      text('xr-status', sharedBoard.active ? 'Same physical table. Use Two marks if automatic alignment is unavailable.' : mode === 'immersive-ar' ? 'Choose an outlined tabletop, or wait for your saved arena to be located.' : 'Select a machine for its Actions menu. Hold both hand pinches to move, turn or resize the arena.'); log(`${mode} started.`);
      state.xrFrame = session.requestAnimationFrame(xrFrame); $('quest-dialog').close?.(); updateUI();
    } catch (error) {
      if (session && state.session === session) { try { await session.end(); } catch (_) { endSession(session); } }
      state.entering = false;
      text('xr-status', `Could not enter ${mode === 'immersive-ar' ? 'passthrough' : 'VR'}: ${error.message}. You can retry.`);
      log(`XR entry failed: ${error.message}`); updateUI(); startDesktop();
    }
  }
  async function detect() {
    if (!isSecureContext || !navigator.xr) {
      const reason = !isSecureContext ? 'Open the HTTPS link in Quest Browser to enter XR.' : 'Desktop preview ready. Open this link in Quest Browser for VR or passthrough.';
      text('xr-status', reason);
    } else {
      const result = await Promise.allSettled(['immersive-ar', 'immersive-vr'].map(mode => navigator.xr.isSessionSupported(mode)));
      state.capabilities.ar = result[0].status === 'fulfilled' && result[0].value;
      state.capabilities.vr = result[1].status === 'fulfilled' && result[1].value;
      text('xr-status', state.capabilities.ar || state.capabilities.vr ? 'Headset ready. Choose passthrough or VR to enter.' : 'No immersive headset detected. The desktop preview is available.');
    }
    text('enter-ar', 'Enter passthrough'); text('enter-vr', 'Enter VR');
    text('support-ar', state.capabilities.ar ? 'Available' : 'Not available here'); text('support-vr', state.capabilities.vr ? 'Available' : 'Not available here'); updateUI();
  }
  function diagnostics() {
    return { version: 'xr-0.7.0', capturedAt: new Date().toISOString(), userAgent: navigator.userAgent,
      secureContext: isSecureContext, capabilities: state.capabilities, sessionMode: state.mode, referenceSpace: state.space ? state.floor ? 'local-floor' : 'local' : null,
      metrics: metrics(), rendering: { antialiasRequested: true, desktopAntialias: state.desktopAntialias, xr: state.xrRendering }, measurement: 'Animation callback intervals; not GPU time or power measurements.', lastSession: state.lastSession,
      settings: state.settings, match: timeline.shown ? { turn: timeline.shown.turn, round: timeline.shown.round, status: timeline.shown.status, winner: timeline.shown.winner, scores: timeline.shown.players.map(p => ({ id: p.id, score: p.score })) } : null,
      human: { player: draft.player, yourTurn: humanTurn(), mode: draft.mode, pending: draft.pending, canCommit: draft.canCommit, decision: draft.decision },
      gesture: { active: gestures.active, blocked: gestures.blocked, phase: gestures.phase },
      placement: placement.diagnostics(), sharedTable: sharedBoard.diagnostics(),
      inputs: state.inputs, tableWidthMeters: state.table.scale, error: state.error, logs: state.logs };
  }
  function bind() {
    $('xr-setup').addEventListener('submit', e => {
      e.preventDefault();
      if (!$('seed').value.trim()) { $('seed').setCustomValidity('Enter a match seed.'); $('seed').reportValidity(); return; }
      newMatch(); $('new-dialog').close();
    });
    $('seed').addEventListener('input', () => $('seed').setCustomValidity(''));
    $('new-dialog').addEventListener('close', () => {
      if (!state.settings) return;
      $('seed').setCustomValidity('');
      for (const key of ['players', 'size', 'layout', 'rounds', 'seed']) $(key).value = state.settings[key];
      $('features').checked = state.settings.features;
    });
    $('play-again').addEventListener('click', newMatch);
    $('camera-reset').addEventListener('click', () => { state.table.scale = 1.2; execute('place'); });
    $('camera-rotate').addEventListener('click', () => { state.camera.yaw += Math.PI / 2; });
    $('camera-plus').addEventListener('click', () => { state.camera.distance = Math.max(.48, state.camera.distance / 1.15); });
    $('camera-minus').addEventListener('click', () => { state.camera.distance = Math.min(2.2, state.camera.distance * 1.15); });
    $('enter-ar').addEventListener('click', () => enter('immersive-ar')); $('enter-vr').addEventListener('click', () => enter('immersive-vr'));
    const actions = { 'play-toggle': 'play', 'step-turn': 'step', 'restart-match': 'restart', recenter: 'place', 'scale-down': 'smaller', 'scale-up': 'larger', 'height-down': 'lower', 'height-up': 'raise', 'exit-xr': 'exit' };
    Object.entries(actions).forEach(([id, action]) => $(id).addEventListener('click', () => execute(action)));
    const placementActions = { 'find-table': 'placement-find', 'scan-room': 'placement-scan', 'manual-placement': 'placement-manual', 'save-placement': 'placement-save', 'retry-placement': 'placement-retry', 'forget-placement': 'placement-forget' };
    Object.entries(placementActions).forEach(([id, action]) => $(id).addEventListener('click', () => placementAction(action)));
    for (const id of ['human-move', 'human-attack', 'human-hold', 'human-confirm', 'human-clear', 'human-switch']) $(id).addEventListener('click', () => execute(id));
    $('new-seed').addEventListener('click', () => { const seed = new Uint32Array(1); crypto.getRandomValues(seed); $('seed').value = 'QUEST-' + seed[0].toString(36).toUpperCase(); $('seed').setCustomValidity(''); });
    $('export-diagnostics').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(diagnostics(), null, 2)], { type: 'application/json' }), url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = 'vector-arena-quest-diagnostics.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    let pointer;
    const rayAt = e => { const r = canvas.getBoundingClientRect(), c = camera(); return M.desktopRay((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2, c.eye, c.target, r.width / r.height, DESKTOP_FOV); };
    canvas.addEventListener('pointerdown', e => { pointer = { x: e.clientX, y: e.clientY, distance: 0 }; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointermove', e => {
      if (state.session) return;
      if (pointer) { hoverCell(null); const dx = e.clientX - pointer.x, dy = e.clientY - pointer.y; pointer.distance += Math.hypot(dx, dy); state.camera.yaw -= dx * .006; state.camera.pitch = M.clamp(state.camera.pitch + dy * .005, .25, 1.35); pointer.x = e.clientX; pointer.y = e.clientY; }
      else { const hit = pick(rayAt(e)); state.hoverId = hit?.kind === 'button' ? hit.id : null; hoverCell(hit?.kind === 'cell' ? hit.cell : null); canvas.style.cursor = hit ? 'pointer' : 'grab'; }
    });
    canvas.addEventListener('pointerup', e => { if (pointer && pointer.distance < 6 && !state.session) select(rayAt(e)); pointer = null; });
    canvas.addEventListener('pointerleave', () => hoverCell(null));
    canvas.addEventListener('pointercancel', () => { pointer = null; });
    canvas.addEventListener('wheel', e => { e.preventDefault(); state.camera.distance = M.clamp(state.camera.distance + e.deltaY * .001, .48, 2.2); }, { passive: false });
    canvas.addEventListener('keydown', e => { if (e.code === 'Enter' && humanTurn()) { e.preventDefault(); execute('human-confirm'); } else if (e.code === 'Escape' && humanTurn()) { e.preventDefault(); execute('human-clear'); } else if (e.code === 'Space') { e.preventDefault(); execute('play'); } else if (e.code === 'ArrowRight') { e.preventDefault(); execute('step'); } });
    document.addEventListener('visibilitychange', () => { state.previous = null; if (!state.session) { if (document.hidden) stopDesktop(); else startDesktop(); } });
    canvas.addEventListener('webglcontextlost', e => {
      cancelHands();
      e.preventDefault(); state.lost = true; stopDesktop(); state.playing = false; state.singleStep = false;
      text('xr-status', 'Graphics context interrupted. Waiting for recovery…');
      if (state.session && !state.entering) state.session.end().catch(() => {});
    });
    canvas.addEventListener('webglcontextrestored', () => {
      state.lost = false;
      state.desktopAntialias = gl.getContextAttributes()?.antialias ?? null;
      try { renderer = new ArenaXRRenderer(gl); text('xr-status', network() ? 'Graphics restored. Rejoining the match.' : 'Graphics restored. Match is paused.'); updateUI(); startDesktop(); } catch (error) { fail(error); }
    });
    navigator.xr?.addEventListener('devicechange', detect);
    window.addEventListener('pagehide', event => { stopDesktop(); if (!event.persisted) worker?.terminate(); state.session?.end().catch(() => {}); });
    window.addEventListener('pageshow', () => { state.previous = null; startDesktop(); });
  }
  try {
    loadQuery(); bind();
    gl = canvas.getContext('webgl', { alpha: true, antialias: true, powerPreference: 'low-power', preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL is unavailable. Enable hardware graphics or open this page in Quest Browser.');
    state.desktopAntialias = gl.getContextAttributes()?.antialias ?? null;
    renderer = new ArenaXRRenderer(gl);
    worker = new Worker('xr-simulation.js?v=rtc-1'); worker.onmessage = e => simulationMessage(e.data); worker.onerror = e => fail(new Error(e.message || 'The AI worker could not start. Reload the HTTPS page.'));
    lobby = window.ArenaLobby?.create({ update: receiveRoom, left: leaveRoom, connection });
    newMatch(); startDesktop(); detect(); lobby?.init();
  } catch (error) { fail(error); detect(); }
  window.VectorArenaXR = Object.freeze({ diagnostics, snapshot: () => timeline.shown ? JSON.parse(JSON.stringify(timeline.shown)) : null });
})();
