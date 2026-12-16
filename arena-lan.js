/* One seat protocol for LAN and direct peers. Only the host resolves turns and previews. */
(function (root) {
  'use strict';
  const KEY = 'vector-arena:lan:v1';
  const supported = () => ['http:', 'https:'].includes(root.location?.protocol);
  const validSeat = seat => typeof seat?.code === 'string' && seat.code && typeof seat.token === 'string' && seat.token &&
    Number.isInteger(seat.player) && seat.player >= 1 && seat.player <= 4;
  const expired = () => new Error('The room or match changed. Review your turn.');
  function remember(seat, key) {
    try {
      if (seat) root.sessionStorage.setItem(key, JSON.stringify(seat));
      else root.sessionStorage.removeItem(key);
    } catch (_) { /* Play can continue without reload support. */ }
  }
  async function request(body) {
    if (!supported()) throw new Error('Open the LAN host address to play with friends.');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const options = { signal: controller.signal, redirect: 'error', mode: 'same-origin', cache: 'no-store', credentials: 'omit' };
      if (body) Object.assign(options, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const response = await root.fetch('/api/lan', options);
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        const error = new Error(data?.error || 'Cannot reach the LAN host. Check the address and network.');
        error.status = response.status;
        throw error;
      }
      return data;
    } catch (error) {
      if (error.status) throw error;
      throw new Error('Lost contact with the LAN host. Check your connection.');
    } finally { clearTimeout(timeout); }
  }
  async function detect() {
    if (!supported()) return null;
    const host = await request().catch(() => null);
    return host?.version === 1 && Array.isArray(host.urls) ? host : null;
  }
  function connect(handlers = {}, transport = null) {
    const key = transport?.storageKey || KEY;
    const exchange = transport ? transport.request : request;
    let current = null, entering = false;
    if (transport) {
      transport.changed = () => { if (current) refresh(current); };
      transport.ended = message => { if (current) forget(message); };
      transport.disconnected = message => {
        if (!current || current.offline) return;
        current.offline = true;
        handlers.offline?.(message);
      };
    }
    function forget(reason) {
      clearTimeout(current.timer);
      current = null;
      remember(null, key);
      transport?.close();
      handlers.left?.(reason);
    }
    async function send(seat, action, fields) {
      if (!seat || current !== seat) throw expired();
      try {
        const result = await exchange({ action, code: seat.code, token: seat.token, ...fields });
        if (current !== seat) throw expired();
        return result;
      } catch (error) {
        if (current !== seat) throw expired();
        if (error.status === 401) forget(error.message);
        else if (!seat.offline && (!error.status || error.status >= 500 || action === 'poll')) {
          seat.offline = true;
          handlers.offline?.(error.message);
        }
        throw error;
      }
    }
    async function poll(seat) {
      const { room, turn } = seat;
      const data = await send(seat, 'poll', { revision: room?.revision ?? null, match: room?.match ?? null, turn }).catch(() => null);
      if (!data || current !== seat) return;
      if (seat.offline) { seat.offline = false; handlers.online?.(); }
      if (data.unchanged) return;
      const { game, events, ...metadata } = data;
      seat.room = metadata;
      if (transport) transport.phase = data.phase;
      seat.turn = data.phase === 'lobby' ? null : game?.turn ?? events?.at(-1)?.after.turn ?? turn;
      handlers.update?.(data);
    }
    // A mutation during an in-flight poll needs one fresh poll, never a racing pair.
    async function refresh(seat) {
      if (seat.polling) await seat.polling;
      if (current !== seat || seat.polling) return;
      clearTimeout(seat.timer);
      seat.polling = poll(seat);
      try { await seat.polling; }
      finally {
        seat.polling = null;
        if (current === seat) {
          const delay = seat.offline ? 1500 : transport ? 12000 : root.document?.hidden ? 1000 : 350;
          seat.timer = setTimeout(() => refresh(seat), delay);
        }
      }
    }
    async function enter(credentials) {
      if (!validSeat(credentials)) throw new Error('The host did not assign a squad.');
      const { code, token, player } = credentials;
      // A peer host lives in a dedicated worker and cannot resume after the tab closes.
      remember(transport && player === 1 ? null : { code, token, player }, key);
      const seat = current = { code, token, player, room: null, turn: null };
      await refresh(seat);
      return current === seat;
    }
    async function resume(invite) {
      if (current || entering || !supported()) return !!current;
      let saved;
      try { saved = JSON.parse(root.sessionStorage.getItem(key)); } catch (_) { return false; }
      return validSeat(saved) && (!invite || saved.code === invite.toUpperCase()) ? enter(saved) : false;
    }
    async function open(action, name, fields) {
      if (current || entering) throw new Error('Leave the current lobby before joining another.');
      entering = true;
      try {
        const credentials = await exchange({ action, name: name.trim(), ...fields });
        return await enter(credentials);
      } finally { entering = false; }
    }
    async function leave() {
      if (!current) return;
      const seat = current;
      const { code, token } = seat;
      const leaving = exchange({ action: 'leave', code, token }).catch(() => {});
      if (transport) await leaving;
      if (current === seat) forget('');
      if (!transport) await leaving;
    }
    async function setTablePose(pose) {
      const seat = current, room = seat?.room;
      if (!room?.settings.sharedTable || room.phase !== 'playing' || room.host !== seat.player)
        throw new Error('Only the active shared table host can place the arena.');
      // Sequence LAN writes so a late drag cannot replace a newer position or clear.
      const publish = async () => {
        if (current !== seat || seat.room.match !== room.match || seat.room.phase !== 'playing') throw expired();
        await send(seat, 'table', { match: room.match, pose });
        await refresh(seat);
      };
      seat.tableWrite = (seat.tableWrite || Promise.resolve()).then(publish, publish);
      return seat.tableWrite;
    }
    async function command(action, decision, expectedTurn) {
      const seat = current, match = seat?.room?.match;
      if (!seat?.room) throw new Error('Wait for the LAN lobby to connect.');
      const plan = action === 'preview' || action === 'human';
      if (plan && (seat.room.phase !== 'playing' || expectedTurn !== seat.turn)) throw expired();
      const result = await send(seat, action, plan ? { match, expectedTurn, decision } : {});
      if (current !== seat) throw expired();
      if (action === 'preview') {
        if (match !== seat.room.match || expectedTurn !== seat.turn || seat.room.phase !== 'playing') throw expired();
        return result.options;
      }
      await refresh(seat);
    }
    return {
      detect: transport ? transport.detect : detect, resume, leave, setTablePose,
      get player() { return current?.player || 0; },
      get code() { return current?.code || ''; },
      get room() { return current?.room || null; },
      create: (name, settings) => open('create', name, { settings }),
      join: (name, code) => open('join', name, { code: code.trim().toUpperCase() }),
      start: () => command('start'), rematch: () => command('rematch'),
      preview: (decision, turn) => command('preview', decision, turn),
      submit: (decision, turn) => command('human', decision, turn)
    };
  }
  if (typeof module === 'object' && module.exports) module.exports = { connect };
  else root.ArenaLAN = Object.freeze({ connect });
})(globalThis);
