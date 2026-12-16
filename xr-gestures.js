/* Native hand-action ownership and a level, pivot-preserving two-hand grab. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ArenaXRGestures = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const ARM_MS = 100, SMOOTH_MS = 45, MAX_GAP_MS = 250;
  const MIN_SPAN = .12, MIN_HORIZONTAL_SPAN = .08, MIN_SCALE = .7, MAX_SCALE = 1.8;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const validPoint = point => Array.isArray(point) && point.length === 3 && point.every(Number.isFinite);
  const validSource = source => source && (source.handedness === 'left' || source.handedness === 'right');
  const copyTable = table => ({ position: table.position.slice(), yaw: table.yaw, scale: table.scale });
  const validTable = table => table && validPoint(table.position) && Number.isFinite(table.yaw) &&
    Number.isFinite(table.scale) && table.scale >= MIN_SCALE && table.scale <= MAX_SCALE;
  const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
  function geometry(points) {
    const vector = points[1].map((value, i) => value - points[0][i]);
    const span = Math.hypot(...vector), horizontal = Math.hypot(vector[0], vector[2]);
    if (span < MIN_SPAN || horizontal < MIN_HORIZONTAL_SPAN) return null;
    return { midpoint: points[0].map((value, i) => (value + points[1][i]) / 2), span,
      // Table yaw maps local +X toward world -Z.
      angle: Math.atan2(-vector[2], vector[0]) };
  }
  class Controller {
    constructor() { this.reset(); }
    reset() {
      this.cycles = new Map(); this.phase = 'idle'; this.base = null; this.smoothed = null;
      this.armStarted = null; this.previousTime = null; this.lastRawAngle = null; this.unwrappedAngle = null;
    }
    get active() { return this.phase === 'active'; }
    get blocked() { return this.phase !== 'idle'; }
    pressed() { return Array.from(this.cycles.entries()).filter(([, cycle]) => cycle.pressed); }
    consume() { for (const cycle of this.cycles.values()) cycle.consumed = true; }
    clearTransform() {
      this.base = null; this.smoothed = null; this.armStarted = null; this.previousTime = null;
      this.lastRawAngle = null; this.unwrappedAngle = null;
    }
    start(source) {
      if (!validSource(source)) return;
      const previous = this.cycles.get(source);
      // Duplicate native start events must not resurrect a consumed cycle.
      if (previous?.pressed) return;
      this.cycles.set(source, { pressed: true, consumed: this.blocked });
      const pressed = this.pressed();
      if (pressed.length >= 2) {
        this.consume();
        if (this.phase === 'idle') { this.phase = 'arming'; this.clearTransform(); }
        if (pressed.length !== 2 || pressed[0][0].handedness === pressed[1][0].handedness) this.cancel();
      }
    }
    end(source) {
      const cycle = this.cycles.get(source);
      if (!cycle) return;
      cycle.pressed = false;
      // WebXR sends select BEFORE selectend on a successful release. End is
      // cleanup only, never an alternate way to activate a control.
      if (this.phase === 'arming' || this.phase === 'active') { this.consume(); this.phase = 'release'; this.clearTransform(); }
      if (this.phase === 'release' && !this.pressed().length) this.phase = 'idle';
    }
    remove(source) {
      const cycle = this.cycles.get(source);
      this.cycles.delete(source);
      if (cycle?.pressed || this.active || this.phase === 'arming') this.cancel();
      if (!this.pressed().length) this.phase = 'idle';
    }
    canSelect(source) {
      const cycle = this.cycles.get(source);
      if (!cycle?.pressed || cycle.consumed || this.blocked || this.pressed().length !== 1) return false;
      cycle.consumed = true;
      return true;
    }
    cancel() {
      this.consume(); this.clearTransform();
      // Keep native pressed state until its end/removal. Inferred joint poses
      // alone can neither release the latch nor start a new click cycle.
      this.phase = this.pressed().length ? 'release' : 'idle';
    }
    result(table = null, points = null) {
      return { active: this.active, blocked: this.blocked, phase: this.phase,
        table: table ? copyTable(table) : null, points: points ? points.map(point => point.slice()) : null };
    }
    update(samples, table, time) {
      if (this.phase === 'idle' || this.phase === 'release') return this.result();
      if (!validTable(table) || !Number.isFinite(time) || !Array.isArray(samples)) { this.cancel(); return this.result(); }
      if (this.previousTime !== null && (time < this.previousTime || time - this.previousTime > MAX_GAP_MS)) { this.cancel(); return this.result(); }
      const pressed = this.pressed();
      if (pressed.length !== 2) { this.cancel(); return this.result(); }
      const sources = ['left', 'right'].map(hand => pressed.find(([source]) => source.handedness === hand)?.[0]);
      if (sources.some(source => !source)) { this.cancel(); return this.result(); }
      const matches = sources.map(source => samples.filter(sample => sample?.source === source));
      if (matches.some(list => list.length !== 1 || !validPoint(list[0].position))) { this.cancel(); return this.result(); }
      const points = matches.map(list => list[0].position.slice()), current = geometry(points);
      if (!current) { this.cancel(); return this.result(); }
      if (this.phase === 'arming') {
        if (this.armStarted === null) this.armStarted = time;
        this.previousTime = time;
        if (time - this.armStarted < ARM_MS) return this.result(null, points);
        // Capture at takeover, not at the first sample: movement during the
        // short arming period cannot make the arena jump into a new pose.
        this.base = { table: copyTable(table), midpoint: current.midpoint.slice(), span: current.span, angle: current.angle };
        this.smoothed = { midpoint: current.midpoint.slice(), logRatio: 0, angle: current.angle };
        this.lastRawAngle = current.angle; this.unwrappedAngle = current.angle; this.phase = 'active';
        return this.result(table, points);
      }
      const elapsed = time - this.previousTime; this.previousTime = time;
      this.unwrappedAngle += wrap(current.angle - this.lastRawAngle); this.lastRawAngle = current.angle;
      const amount = 1 - Math.exp(-elapsed / SMOOTH_MS);
      this.smoothed.midpoint = this.smoothed.midpoint.map((value, i) => value + (current.midpoint[i] - value) * amount);
      this.smoothed.logRatio += (Math.log(current.span / this.base.span) - this.smoothed.logRatio) * amount;
      this.smoothed.angle += (this.unwrappedAngle - this.smoothed.angle) * amount;
      const scale = clamp(this.base.table.scale * Math.exp(this.smoothed.logRatio), MIN_SCALE, MAX_SCALE);
      const ratio = scale / this.base.table.scale, yawDelta = this.smoothed.angle - this.base.angle;
      const c = Math.cos(yawDelta), s = Math.sin(yawDelta);
      const offset = this.base.table.position.map((value, i) => (value - this.base.midpoint[i]) * ratio);
      const rotated = [c * offset[0] + s * offset[2], offset[1], -s * offset[0] + c * offset[2]];
      const position = this.smoothed.midpoint.map((value, i) => value + rotated[i]);
      return this.result({ position, yaw: this.base.table.yaw + yawDelta, scale }, points);
    }
  }
  return Object.freeze({ Controller });
});
