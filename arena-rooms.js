/* One authority runs the same lobby, AI and turn rules on LAN and in the host headset. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./battle-engine.js'), require('./xr-simulation.js'), require('./xr-core.js'), require('node:crypto').webcrypto);
  } else root.ArenaRooms = factory(root.BattleEngine, root.ArenaSimulation, root.ArenaXRCore, root.crypto);
})(globalThis, function (Battle, Simulation, Core, crypto) {
  'use strict';

  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const MAX_EVENTS = 4;
  function reject(status, message) {
    throw Object.assign(new Error(message), { status });
  }
  function settingsFor(input) {
    const { players, size, seed, layout, rounds, features } = input || {};
    if (![2, 3, 4].includes(players) || ![13, 18, 23].includes(size) || ![4, 6, 8].includes(rounds) ||
        !['crossfire', 'open', 'highground'].includes(layout) || typeof features !== 'boolean' ||
        typeof seed !== 'string' || !seed.trim() || seed.length > 80) reject(400, 'Check the match settings.');
    const settings = { players, size, seed: seed.trim(), layout, rounds, features };
    if (input.sharedTable === true) settings.sharedTable = true;
    return settings;
  }
  function relativeMatrix(matrix) {
    if (!Array.isArray(matrix) || !Core.isRigidMatrix(matrix) || Math.hypot(matrix[12], matrix[13], matrix[14]) > 20)
      reject(400, 'Invalid relative table transform.');
    return [...matrix];
  }
  function tablePoseFor(pose) {
    if (pose === null) return null;
    const { scale, shared, marks } = pose || {};
    if (!Number.isFinite(scale) || scale < .7 || scale > 1.8 || (shared == null && marks == null))
      reject(400, 'A valid table size and alignment reference are required.');
    if (shared != null && (typeof shared.id !== 'string' || !/^[a-f0-9]{64}$/.test(shared.id)))
      reject(400, 'Invalid shared space digest.');
    if (marks != null && (!Number.isFinite(marks.distance) || marks.distance < .2 || marks.distance > 3))
      reject(400, 'Invalid table marker spacing.');
    // Forward only relative transforms. Local anchors, plane geometry and hands stay on the device.
    return {
      scale,
      shared: shared == null ? null : { id: shared.id, matrix: relativeMatrix(shared.matrix) },
      marks: marks == null ? null : { distance: marks.distance, matrix: relativeMatrix(marks.matrix) }
    };
  }
  function newGame(settings) {
    // Use the same level generation and battle setup as a solo match.
    let result;
    Simulation.create(message => { result = message; })({ type: 'new', id: 1, settings });
    if (result.type !== 'ready') reject(400, result.message);
    return result.game;
  }
  function poll(room, request) {
    const { revision, match, host, settings, game, seats } = room;
    if (request.revision === revision && request.match === match && (!game || request.turn === game.turn)) return { unchanged: true };
    const phase = !game ? 'lobby' : game.status === 'finished' ? 'finished' : 'playing';
    const players = seats.map((seat, i) => ({ id: i + 1, name: seat ? seat.name : 'AI', ai: !seat }));
    const result = { revision, match, phase, host, settings, players };
    if (settings.sharedTable) result.tablePose = room.tablePose;
    if (game) {
      const gap = Number.isInteger(request.turn) ? game.turn - request.turn : -1;
      if (request.match !== match || gap < 0 || gap > room.events.length)
        result.game = Battle.snapshot(game);
      else result.events = room.events.slice(room.events.length - gap);
    }
    return result;
  }

  function createRooms({ aiDelayMs = 1100, sessionMs = 60000, now = Date.now, peerHost = false, onChange } = {}) {
    const rooms = new Map();
    function changed(room) {
      room.revision++;
      onChange?.();
    }
    function join(room, name) {
      if (room.game) reject(409, 'This match has started. Join when the host returns to the lobby.');
      const index = room.seats.indexOf(null);
      if (index < 0) reject(409, 'This room is full.');
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 24 || /[\x00-\x1f\x7f]/.test(name))
        reject(400, 'Enter a name between 1 and 24 characters.');
      const token = Array.from(crypto.getRandomValues(new Uint8Array(24)), n => n.toString(16).padStart(2, '0')).join('');
      room.seats[index] = { name: name.trim(), token, seen: now() };
      changed(room);
      return { code: room.code, token, player: index + 1 };
    }
    function scheduleAI(room) {
      if (room.timer || room.game?.status !== 'running' || room.seats[room.game.activePlayer - 1]) return;
      room.timer = setTimeout(() => {
        room.timer = null;
        record(room, Battle.nextTurn(room.game));
      }, aiDelayMs);
      room.timer.unref?.();
    }
    function record(room, event) {
      room.events.push(event);
      if (room.events.length > MAX_EVENTS) room.events.shift();
      changed(room);
      scheduleAI(room);
    }
    function leave(room, index) {
      room.seats[index] = null;
      if (room.host === index + 1) {
        room.host = peerHost ? 0 : room.seats.findIndex(Boolean) + 1;
        room.tablePose = null;
      }
      changed(room);
      if (room.host) scheduleAI(room);
      else {
        clearTimeout(room.timer);
        rooms.delete(room.code);
      }
    }
    function expire(room) {
      room.seats.forEach((seat, i) => {
        if (seat && !(peerHost && room.host === i + 1) && now() - seat.seen >= sessionMs) leave(room, i);
      });
    }
    const cleanup = setInterval(() => rooms.forEach(expire), 5000);
    cleanup.unref?.();
    function close() {
      clearInterval(cleanup);
      for (const room of rooms.values()) clearTimeout(room.timer);
      rooms.clear();
    }
    function receive(request) {
      if (!request || typeof request !== 'object' || Array.isArray(request)) reject(400, 'Expected a lobby command.');
      const { action, token, match, expectedTurn, decision } = request;
      if (action === 'create') {
        if (rooms.size >= 32) reject(503, 'The host has too many open rooms. Try again later.');
        const settings = settingsFor(request.settings);
        let code;
        if (peerHost) {
          if (rooms.size) reject(409, 'This device already hosts a room.');
          code = request.code;
          if (typeof code !== 'string' || !/^[A-Z0-9]{6}$/.test(code)) reject(400, 'Use the six-character room code.');
        } else {
          // LAN callers cannot reserve a supplied code. The alphabet has 32 symbols.
          do {
            code = Array.from(crypto.getRandomValues(new Uint8Array(6)), n => CODE_CHARS[n % CODE_CHARS.length]).join('');
          } while (rooms.has(code));
        }
        const room = { code, settings, seats: Array(settings.players).fill(null), host: 1, revision: 0, match: 0, events: [], game: null, tablePose: null };
        const identity = join(room, request.name);
        rooms.set(code, room);
        return identity;
      }
      const code = typeof request.code === 'string' ? request.code.trim().toUpperCase() : '';
      const room = rooms.get(code);
      if (room) expire(room);
      if (action === 'join') {
        if (!rooms.has(code)) reject(404, 'Room not found. Check the code and host address.');
        return join(room, request.name);
      }
      const index = room && typeof token === 'string' ? room.seats.findIndex(seat => seat?.token === token) : -1;
      if (index < 0) reject(401, 'Your seat expired. Return to the lobby.');
      room.seats[index].seen = now();
      if (action === 'poll') return poll(room, request);
      if (action === 'leave') leave(room, index);
      else if (action === 'start' || action === 'rematch') {
        if (room.host !== index + 1) reject(403, 'Only the host can start a match.');
        if (action === 'start') {
          if (room.game) reject(409, 'This match has already started.');
          room.game = newGame(room.settings);
          room.match++;
          scheduleAI(room);
        } else {
          if (room.game?.status !== 'finished') reject(409, 'Finish this match first.');
          room.game = null;
          room.events = [];
        }
        room.tablePose = null;
        changed(room);
      } else if (action === 'table') {
        if (room.host !== index + 1) reject(403, 'Only the host can place the shared table.');
        if (!room.settings.sharedTable || room.game?.status !== 'running' || match !== room.match)
          reject(409, 'Shared placement is unavailable for this match.');
        room.tablePose = tablePoseFor(request.pose);
        changed(room);
      } else if (action === 'preview' || action === 'human') {
        const game = room.game;
        if (game?.status !== 'running' || match !== room.match || expectedTurn !== game.turn)
          reject(409, 'The turn has changed. Review the current board.');
        if (game.activePlayer !== index + 1) reject(403, 'Wait for your squad’s turn.');
        if (action === 'preview') return { options: Battle.humanOptions(game, decision) };
        // The engine validates ownership, movement, target range and skill before spending a turn.
        if (decision && typeof decision === 'object') delete decision.reason;
        let event;
        try { event = Battle.applyPlan(game, decision); }
        catch (error) { reject(400, error.message); }
        record(room, event);
      } else reject(400, 'Unknown lobby command.');
      return { ok: true };
    }
    return { receive, close };
  }

  return { createRooms, reject };
});
