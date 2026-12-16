/* Exchange a board relative to a common origin. Each headset keeps its tracking space private. */
(function (root, factory) {
  'use strict';
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./xr-alignment.js') : root.ArenaXRAlignment,
    node ? require('./xr-placement.js') : root.ArenaXRPlacement,
    node ? require('./xr-surfaces.js') : root.ArenaXRSurfaces);
  if (node) module.exports = api;
  else root.ArenaTableSync = api;
})(globalThis, function (Alignment, Placement, Surfaces) {
  'use strict';

  function changed(a, b) {
    if (!a || !b) return a !== b;
    if (Math.abs(a.scale - b.scale) > .002 || a.shared?.id !== b.shared?.id || a.marks?.distance !== b.marks?.distance) return true;
    for (const key of ['shared', 'marks']) {
      const left = a[key], right = b[key];
      if (!!left !== !!right) return true;
      if (left && left.matrix.some((n, i) => Math.abs(n - right.matrix[i]) > .003)) return true;
    }
    return false;
  }

  class Board {
    constructor() {
      this.alignment = new Alignment.Alignment();
      this.active = false;
      this.epoch = 0;
    }
    begin(session, space, client) {
      this.end();
      const room = client?.room;
      if (!room?.settings.sharedTable || room.phase !== 'playing') return;
      this.client = client;
      this.host = room.host === client.player;
      this.match = room.match;
      this.active = true;
      this.local = false;
      this.sent = room.tablePose || null;
      this.nextSend = -Infinity;
      this.inFlight = false;
      this.error = '';
      this.alignment.begin(session, space, client.code + '/' + room.match);
    }
    end() {
      this.epoch++;
      this.alignment.end();
      this.cancelMarks();
      this.client = this.resolved = this.sent = null;
      this.active = this.host = this.local = false;
      this.railTurns = 0; this.error = '';
    }
    get following() { return this.active && !this.host && !this.local; }
    get awaitingBasis() { return this.host && !this.alignment.shared && !this.alignment.marks; }
    get method() {
      if (!this.active || this.local) return null;
      if (this.following) return this.resolved?.method || null;
      return this.alignment.shared ? 'shared' : this.alignment.marks ? 'marks' : null;
    }
    resetLocal() {
      this.cancelMarks(); this.alignment.resetLocal(); this.resolved = null;
    }
    startMarks(candidates) {
      this.cancelMarks();
      this.local = false;
      this.marking = true;
      this.touch = !candidates?.length;
    }
    cancelMarks() {
      this.marking = this.touch = false;
      this.first = this.hover = null;
      this.feedback = '';
    }
    chooseLocal(enabled) {
      this.cancelMarks();
      this.local = !!enabled;
      this.resolved = null;
    }
    // A is the center of the board. B fixes the direction of the Cyan edge.
    mark(hit, placement, scale) {
      if (!this.marking) return false;
      if (!hit) {
        this.feedback = this.touch ? 'Pinch at the mark or put the grip there and select.' : 'Aim at the tabletop or switch to touch mode.';
        return false;
      }
      if (!this.first) {
        this.first = hit; this.feedback = ''; return false;
      }
      const a = this.first, b = hit;
      if (a.candidate && a.candidate.plane !== b.candidate?.plane) {
        this.feedback = 'Use the same tabletop for both marks.'; return false;
      }
      if (!this.alignment.setMarks(a.position, b.position)) {
        this.feedback = 'Choose B on the same level, 20 cm to 3 m from A.'; return false;
      }
      const marks = this.alignment.marks;
      const target = this.client.room.tablePose?.marks;
      if (!this.host && target && Math.abs(target.distance - marks.distance) > Math.max(.04, target.distance * .1)) {
        this.alignment.clearMarks();
        this.feedback = 'Check mark B. Host spacing ' + Math.round(target.distance * 100) + ' cm.';
        return false;
      }
      if (this.host) {
        let size = Math.min(1.8, Math.max(.7, scale));
        if (a.candidate) {
          const plane = b.candidate;
          const localA = Surfaces.transformPoint(plane.inverse, a.position);
          const localB = Surfaces.transformPoint(plane.inverse, b.position);
          const yaw = Math.atan2(localA[0] - localB[0], localA[2] - localB[2]);
          size = Surfaces.fitScale(plane.polygon, localA, yaw, size);
          if (!size) {
            this.first = null; this.alignment.clearMarks();
            this.feedback = 'Choose A nearer the center of a larger table.';
            return false;
          }
        }
        const matrix = Array.from(marks.matrix);
        matrix[13] += .008;
        if (!placement.useManual(Placement.tableFromMatrix(matrix, size))) {
          this.feedback = 'Could not place the board. Try again.'; return false;
        }
      }
      this.cancelMarks();
      return true;
    }

    publish(pose, time) {
      const client = this.client;
      if (this.inFlight || time < this.nextSend || !changed(pose, this.sent) ||
          client.room?.phase !== 'playing' || client.room.match !== this.match) return;
      const epoch = this.epoch;
      this.inFlight = true;
      this.nextSend = time + 125;
      client.setTablePose(pose).then(() => {
        if (this.epoch !== epoch) return;
        this.sent = pose; this.error = '';
      }).catch(() => {
        if (this.epoch !== epoch) return;
        this.nextSend = time + 1200;
        this.error = 'Could not share the board. Retrying.';
      }).finally(() => { if (this.epoch === epoch) this.inFlight = false; });
    }
    suspend() {
      if (!this.host || this.client.room?.phase !== 'playing' || (!this.sent && !this.inFlight)) return;
      // Queue the clear after any pending drag. An obsolete reply must not
      // suppress publication of the same pose when the viewer returns.
      this.epoch++;
      this.inFlight = false; this.sent = null; this.nextSend = -Infinity;
      this.client.setTablePose(null).catch(() => {});
    }
    update(frame, time, base, connected) {
      if (!this.active) return base;
      this.alignment.update(frame);
      if (this.following) {
        const pose = this.client.room.tablePose;
        // An explicit calibration overrides automatic alignment if both peers
        // have used the physical marks.
        const manual = this.alignment.marks && pose?.marks;
        this.resolved = connected && this.alignment.resolve(manual ? { scale: pose.scale, marks: pose.marks } : pose);
      }
      if (this.host && connected && !this.inFlight && time >= this.nextSend) {
        const ready = !this.marking && base.tableVisible && (!base.blocksGame || base.phase === 'editing');
        if (ready || base.phase !== 'committing') this.publish(ready ? this.alignment.encode(base.table) : null, time);
        // Avoid recomputing two transforms on every frame when stationary.
        this.nextSend = Math.max(this.nextSend, time + 100);
      }
      return this.view(base);
    }
    view(base) {
      if (!this.active || this.local) return base;
      const locked = { ...base, table: null, tableVisible: false, blocksGame: true, saved: false,
        canRetry: false, canForget: false, canSave: false, hover: null, candidates: [] };
      if (this.marking) return { ...locked, phase: 'marking', message: this.feedback || (this.first ?
        'Mark B toward the Cyan edge.' : 'Mark A at the board center.'), markA: this.first?.position, markHover: this.hover?.position };
      if (this.following) {
        const pose = this.client.room.tablePose;
        if (!this.resolved || !pose) return { ...locked, phase: 'waiting', message:
          !pose ? 'Waiting for the host to place the arena.' : pose.marks ?
            'Choose Two marks and use the same A and B as the host.' : 'Looking for the same Quest space.' };
        return { ...locked, phase: 'shared', tableVisible: true, blocksGame: false, table: this.resolved.table,
          message: this.method === 'shared' ? 'Following the host in Quest Shared Space.' : 'Following the host using the two table marks.' };
      }
      if (this.awaitingBasis) return { ...locked, phase: 'waiting', message: 'Finding Quest space. Or choose Two marks.' };
      return { ...base, canSave: false, canForget: false, message: this.error || base.message };
    }
    orient(viewer) {
      if (!this.active || this.local) return 0;
      const [x, , z] = viewer;
      if (Math.hypot(x, z) > .15) {
        const a = Math.atan2(x, z), offset = a - this.railTurns * Math.PI / 2;
        if (Math.abs(Math.atan2(Math.sin(offset), Math.cos(offset))) > Math.PI / 4 + .12)
          this.railTurns = (Math.round(a / (Math.PI / 2)) + 4) % 4;
      }
      return this.railTurns;
    }
    diagnostics() {
      return { active: this.active, host: this.host, following: this.following, method: this.method,
        marking: this.marking, tracking: !!this.alignment.shared, status: this.error || '' };
    }
  }
  return Object.freeze({ Board, changed });
});
