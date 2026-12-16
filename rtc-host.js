/* The creator's headset owns the room. Only its browser passes create to this worker. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./arena-rooms.js'));
  } else {
    importScripts('xr-simulation.js?v=rtc-1', 'xr-core.js?v=table-1', 'arena-rooms.js?v=table-1');
    const host = factory(root.ArenaRooms).create(message => root.postMessage(message));
    root.onmessage = event => host.receive(event.data);
  }
})(globalThis, function (Rooms) {
  'use strict';
  function create(send, options = {}) {
    // Reply before waking all peers. AI and expiry also produce changes between messages.
    let dirty = false;
    function onChange() {
      if (dirty) return;
      dirty = true;
      queueMicrotask(() => {
        dirty = false;
        send({ changed: true });
      });
    }
    const rooms = Rooms.createRooms({ ...options, peerHost: true, onChange });
    function receive(message) {
      const { id, body } = message || {};
      try {
        if (typeof id !== 'string' && !Number.isSafeInteger(id)) Rooms.reject(400, 'Missing request ID.');
        send({ id, result: rooms.receive(body) });
      } catch (error) {
        send({ id, status: error.status || 500, error: error.status ? error.message : 'The host could not process this request.' });
      }
    }
    return { receive, close: rooms.close };
  }
  return { create };
});
