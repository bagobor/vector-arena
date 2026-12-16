/* Express a tabletop in a common reference frame while keeping the local XR origin private. */
(function (root, factory) {
  'use strict';
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./xr-core.js') : root.ArenaXRCore,
    node ? require('./xr-placement.js') : root.ArenaXRPlacement,
    node ? require('node:crypto').webcrypto : root.crypto);
  if (node) module.exports = api;
  if (root) root.ArenaXRAlignment = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Core, Placement, crypto) {
  'use strict';
  const point = p => p?.length === 3 && Array.from(p).every(Number.isFinite);
  const scaleOK = s => Number.isFinite(s) && s >= .7 && s <= 1.8;
  const distanceOK = d => Number.isFinite(d) && d >= .2 && d <= 3;
  const wireMatrix = m => Array.isArray(m) && Core.isRigidMatrix(m) && Math.hypot(m[12], m[13], m[14]) <= 20;

  function spaceId(space) {
    // Quest's experimental implementation uses the spelling UUId.
    try {
      const value = space.UUId ?? space.uuid ?? space.UUID;
      if (typeof value !== 'string') return '';
      const id = value.trim();
      if (!id || /^(null|undefined|unknown|default|pending|none|placeholder)$/i.test(id) || /^[0{}-]+$/.test(id)) return '';
      return /^[0-9a-f-]{32,36}$/i.test(id) ? id.toLowerCase() : id;
    } catch (_) { return ''; }
  }
  async function spaceToken(salt, raw) {
    try {
      const bytes = new TextEncoder().encode(JSON.stringify(['vector-arena/table', salt, raw]));
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
    } catch (_) { return null; }
  }
  function relative(basis, matrix) {
    // Scale describes the game board. Both reference frames use meters.
    const inverse = Core.inverseTable({ matrix: basis, scale: 1 });
    return Array.from(Core.multiply(inverse, matrix));
  }
  class Alignment {
    #tracking = null;
    constructor() {
      this.shared = null;
      this.marks = null;
    }
    async begin(session, localSpace, salt) {
      this.end();
      if (!session?.requestReferenceSpace || !localSpace || !crypto?.subtle || typeof TextEncoder === 'undefined' ||
          typeof salt !== 'string' || !salt.trim()) return false;
      const tracking = this.#tracking = { session, localSpace, salt, identity: null };
      try {
        const space = await session.requestReferenceSpace('shared');
        if (!space || tracking !== this.#tracking) return false;
        tracking.space = space;
        tracking.reset = () => {
          if (tracking !== this.#tracking) return;
          tracking.identity = null;
          this.shared = null;
          this.#identify(tracking);
        };
        space.addEventListener?.('reset', tracking.reset);
        await this.#identify(tracking);
        return tracking === this.#tracking;
      } catch (_) { return false; }
    }
    #identify(tracking) {
      const raw = spaceId(tracking.space);
      if (raw === tracking.identity?.raw) return;
      tracking.identity = null;
      if (!raw) return;
      const identity = tracking.identity = { raw, token: null };
      return spaceToken(tracking.salt, raw).then(token => {
        if (tracking === this.#tracking && tracking.identity === identity) identity.token = token;
      });
    }
    update(frame) {
      this.shared = null;
      const tracking = this.#tracking;
      if (!tracking?.space || !frame || (frame.session && frame.session !== tracking.session)) return null;
      this.#identify(tracking);
      let pose;
      try { pose = frame.getPose(tracking.space, tracking.localSpace); } catch (_) { return null; }
      const id = tracking.identity?.token, matrix = pose?.transform?.matrix;
      if (id && !pose?.emulatedPosition && Core.isRigidMatrix(matrix)) this.shared = { id, matrix: Array.from(matrix) };
      return this.shared;
    }
    setMarks(a, b) {
      this.clearMarks();
      if (!point(a) || !point(b) || Math.abs(a[1] - b[1]) > .06 + 1e-7) return false;
      const dx = b[0] - a[0], dz = b[2] - a[2], distance = Math.hypot(dx, dz);
      if (!distanceOK(distance)) return false;
      // A is the center. B fixes the direction of the Cyan edge (board -Z).
      const matrix = Placement.matrixFor({ position: a, yaw: Math.atan2(-dx, -dz) });
      this.marks = { matrix, distance };
      return true;
    }
    clearMarks() { this.marks = null; }
    resetLocal() {
      this.shared = null;
      this.clearMarks();
    }
    end() {
      const tracking = this.#tracking;
      this.#tracking = null;
      tracking?.space?.removeEventListener?.('reset', tracking.reset);
      this.resetLocal();
    }
    encode(table) {
      if ((!this.shared && !this.marks) || !scaleOK(table?.scale) || !point(table.position) ||
          !Number.isFinite(table.yaw) || (table.matrix && !Core.isRigidMatrix(table.matrix))) return null;
      const matrix = Placement.matrixFor(table);
      const shared = this.shared && { id: this.shared.id, matrix: relative(this.shared.matrix, matrix) };
      const marks = this.marks && { distance: this.marks.distance, matrix: relative(this.marks.matrix, matrix) };
      if ((shared && !wireMatrix(shared.matrix)) || (marks && !wireMatrix(marks.matrix))) return null;
      return { scale: table.scale, shared, marks };
    }
    resolve(pose) {
      if (!scaleOK(pose?.scale)) return null;
      const { shared, marks } = pose;
      if (shared != null && (typeof shared.id !== 'string' || !/^[0-9a-f]{64}$/.test(shared.id) || !wireMatrix(shared.matrix))) return null;
      if (marks != null && (!distanceOK(marks.distance) || !wireMatrix(marks.matrix))) return null;
      let method;
      if (shared && this.shared?.id === shared.id) method = 'shared';
      else if (marks && this.marks && Math.abs(this.marks.distance - marks.distance) <= Math.max(.04, marks.distance * .1)) method = 'marks';
      else return null;
      const matrix = Core.multiply(this[method].matrix, pose[method].matrix);
      return Core.isRigidMatrix(matrix) ? { table: Placement.tableFromMatrix(matrix, pose.scale), method } : null;
    }
  }
  return Object.freeze({ Alignment });
});
