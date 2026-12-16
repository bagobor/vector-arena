/* WebRTC star. Only offers, answers and short-lived rendezvous keys reach the cloud. */
(function (root) {
  'use strict';
  // The Pages build owns all game assets. Only rendezvous uses a different origin.
  const pages = root.location?.origin === 'https://bagobor.github.io' &&
    root.location.pathname.startsWith('/vector-arena/');
  const endpoint = pages ? 'https://neon-arena-forge-26.bagobor.chatgpt.site/api/signal' : '/api/signal';
  const iceServers = [{ urls: 'stun:stun.cloudflare.com:3478' }];
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const failure = (message, status) => Object.assign(new Error(message), { status });
  const unreachable = 'Could not connect to the host. Check Wi-Fi, keep the host tab open, or use the LAN server.';
  const ended = 'The host closed the room. Create or join a new match.';

  async function signal(body) {
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 6500);
    try {
      const options = { mode: pages ? 'cors' : 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal };
      if (pages) Object.assign(options, { credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (body) Object.assign(options, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const response = await root.fetch(endpoint, options);
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) throw failure(data?.error || 'Room service unavailable.', response.status);
      return data;
    } catch (error) {
      if (error.status) throw error;
      throw failure('Cannot reach the room service. Check your connection or use LAN.', 503);
    } finally { clearTimeout(timeout); }
  }

  // The same request envelope crosses the local worker boundary and a guest's data channel.
  function requests(send, onChange) {
    let id = 0;
    const pending = new Map();
    function call(body) {
      if (pending.size >= 24) return Promise.reject(failure('Too many outstanding requests.', 429));
      return new Promise((resolve, reject) => {
        const key = ++id;
        const timer = setTimeout(() => { pending.delete(key); reject(new Error('The host did not respond.')); }, 12000);
        pending.set(key, { resolve, reject, timer });
        try { send({ id: key, body }); }
        catch (error) { clearTimeout(timer); pending.delete(key); reject(error); }
      });
    }
    function receive(message) {
      if (message?.changed) { onChange(); return; }
      const request = pending.get(message?.id);
      if (!request) return;
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(failure(message.error, message.status));
      else request.resolve(message.result);
    }
    function close() {
      for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(new Error('Connection closed.')); }
      pending.clear();
    }
    return { call, receive, close };
  }

  function hostSession(identity, transport, handlers) {
    const worker = new root.Worker('rtc-host.js?v=table-1');
    const peers = new Map();
    let owner, closed = false, inboxTimer, outage = false;
    const local = requests(message => worker.postMessage(message), () => {
      transport.changed();
      for (const peer of peers.values()) if (peer.token) peer.send({ changed: true });
    });
    worker.onmessage = event => local.receive(event.data);
    worker.onerror = () => {
      local.close();
      transport.ended('The match worker stopped. Create a new room.');
    };

    async function answer({ id, sdp }) {
      if (closed || peers.has(id) || peers.size >= 7) return;
      const peer = { token: null, pending: 0 };
      // Only a successful join or a verified guest token can bind a channel.
      async function command(message) {
        if (peer.retired || closed) return;
        const body = message?.body;
        if (!Number.isSafeInteger(message?.id) || !body || JSON.stringify(body).length > 8192 ||
            peer.pending >= 10 || body.code !== identity.code || !owner) return peer.link.close();
        const joining = body.action === 'join';
        const resume = !peer.token && body.action === 'poll' && typeof body.token === 'string';
        const valid = peer.token ? ['poll', 'preview', 'human', 'leave'].includes(body.action) && body.token === peer.token :
          !peer.pending && (joining || resume);
        if (!valid || body.token === owner.token) {
          peer.send({ id: message.id, error: 'This action is unavailable for your seat.', status: 403 }); return;
        }
        peer.pending++;
        try {
          const result = await local.call(body);
          if (peers.get(id) !== peer) return;
          if (joining || resume) {
            peer.token = joining ? result.token : body.token;
            for (const other of peers.values()) if (other !== peer && other.token === peer.token) {
              other.retire({ replaced: true });
            }
          }
          peer.send({ id: message.id, result });
          if (body.action === 'leave') peer.token = null;
        } catch (error) {
          peer.send({ id: message.id, error: error.message, status: error.status || 500 });
        } finally { peer.pending--; }
      }
      try {
        peer.link = root.ArenaRTCLink.create({ iceServers, onMessage: command, onClose() {
          clearTimeout(peer.timer); peers.delete(id);
        } });
        peer.send = message => { try { peer.link.send(message); } catch (_) { peer.link.close(); } };
        peer.retire = notice => {
          // Stop accepting actions before the closing notice drains from the channel.
          peer.retired = true; peer.token = null;
          clearTimeout(peer.timer);
          peer.timer = setTimeout(() => peer.link.close(), 1000);
          peer.send(notice);
        };
        peers.set(id, peer);
        peer.timer = setTimeout(() => { if (!peer.token) peer.link.close(); }, 30000);
        const reply = await peer.link.answer(sdp);
        if (!closed) await signal({ action: 'answer', ...identity, id, sdp: reply });
      } catch (_) { peer.link?.close(); }
    }
    async function inbox() {
      try {
        const { offers } = await signal({ action: 'inbox', ...identity });
        if (closed) return;
        if (outage) handlers.status?.('');
        outage = false;
        for (const offer of offers) answer(offer);
      } catch (error) {
        if (closed) return;
        outage = true;
        handlers.status?.(error.status === 404 ? 'The code expired. Existing connections can keep playing.' :
          'New connections are unavailable. Retrying…');
        if (error.status === 404) return;
      }
      // Keep a small rendezvous window open for reconnects during play.
      inboxTimer = setTimeout(inbox, outage || transport.phase === 'playing' ? 5000 : 1250);
    }
    async function create(body) {
      owner = await local.call({ ...body, code: identity.code });
      inbox();
      return owner;
    }
    function close() {
      if (closed) return;
      closed = true; clearTimeout(inboxTimer);
      for (const peer of peers.values()) peer.token ? peer.retire({ ended: true }) : peer.link.close();
      local.close(); worker.terminate();
      signal({ action: 'close', ...identity }).catch(() => {});
    }
    return { create, request: local.call, close };
  }

  function guestSession(code, transport, handlers) {
    let link, opening, stopped = false, ready = false, lastContact = Date.now();
    const remote = requests(message => link.send(message), () => transport.changed());
    async function establish() {
      let complete;
      const connected = new Promise(resolve => { complete = resolve; });
      const channel = root.ArenaRTCLink.create({
        iceServers,
        onOpen() { if (!stopped && link === channel) { ready = true; complete(true); } },
        onMessage(value) {
          if (stopped || link !== channel) return;
          if (value?.ended) { transport.ended(ended); return; }
          if (value?.replaced) { transport.ended('You rejoined on another tab.'); return; }
          remote.receive(value);
        },
        onClose() {
          complete(false);
          if (stopped || link !== channel) return;
          const wasOpen = ready;
          ready = false; remote.close();
          if (wasOpen) {
            transport.disconnected('Lost contact with the host.');
            transport.changed();
          }
        }
      });
      link = channel;
      let timer;
      try {
        const sdp = await channel.offer();
        if (stopped) throw new Error('Connection cancelled.');
        const { id, guestKey } = await signal({ action: 'offer', code, sdp });
        const deadline = Date.now() + 17500;
        while (!stopped && Date.now() < deadline) {
          await delay(650);
          if (stopped) break;
          const answer = await signal({ action: 'read', code, id, guestKey });
          if (!answer.sdp) continue;
          await channel.accept(answer.sdp);
          timer = setTimeout(() => complete(false), 9500);
          if (await connected) return;
          break;
        }
        throw new Error(unreachable);
      } catch (error) {
        channel.close();
        if (error.status === 404 && transport.phase) throw failure(ended, 401);
        throw error;
      } finally { clearTimeout(timer); }
    }
    async function request(body) {
      if (!ready) {
        if (body.action === 'leave') return;
        if (Date.now() - lastContact > 65000) throw failure('Your connection expired. Join a new room.', 401);
        if (!opening) {
          handlers.status?.(transport.phase ? 'Reconnecting to the host…' : 'Connecting to the host…');
          opening = establish().finally(() => { opening = null; });
        }
        await opening;
      }
      if (stopped || !ready) throw new Error(unreachable);
      const result = await remote.call(body);
      lastContact = Date.now();
      return result;
    }
    return { request, close() { stopped = true; link?.close(); remote.close(); } };
  }

  function connect(handlers = {}) {
    let session;
    const transport = {
      phase: null,
      storageKey: pages ? 'vector-arena:pages:peer:v1' : 'vector-arena:peer:v1',
      async detect() {
        if (!['http:', 'https:'].includes(root.location.protocol)) return null;
        const service = await signal().catch(() => null);
        return service?.version === 1 ? service : null;
      },
      async request(body) {
        if (body.action === 'create') {
          const identity = await signal({ action: 'create' });
          try {
            session = hostSession(identity, transport, handlers);
            return await session.create(body);
          } catch (error) {
            if (session) transport.close();
            else signal({ action: 'close', ...identity }).catch(() => {});
            throw error;
          }
        }
        if (!session) session = guestSession(body.code, transport, handlers);
        try { return await session.request(body); }
        catch (error) {
          if (body.action === 'join') transport.close();
          if (body.action === 'poll' && error.status === 404) throw failure(ended, 401);
          throw error;
        }
      },
      close() {
        const old = session;
        session = null; transport.phase = null;
        old?.close();
      }
    };
    return root.ArenaLAN.connect(handlers, transport);
  }
  root.ArenaRTC = Object.freeze({ connect, pages });
})(globalThis);
