/* Shared, dependency-free WebXR math, picking and presentation timing. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ArenaXRCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const identity = () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  function multiply(a, b) {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++)
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    return out;
  }
  function transform(m, p, w = 1) {
    return [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12] * w,
      m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13] * w,
      m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14] * w];
  }
  const normalize = v => { const l = Math.hypot(...v) || 1; return v.map(n => n / l); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
  function perspective(fov, aspect, near = .01, far = 30) {
    const f = 1 / Math.tan(fov / 2), nf = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
  }
  function lookAt(eye, target) {
    const z = normalize(eye.map((v, i) => v - target[i])), x = normalize(cross([0, 1, 0], z)), y = cross(z, x);
    return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
  }
  function isRigidMatrix(matrix) {
    if (!matrix || matrix.length !== 16 || !Array.from(matrix).every(Number.isFinite) ||
        Math.abs(matrix[3]) > 1e-5 || Math.abs(matrix[7]) > 1e-5 || Math.abs(matrix[11]) > 1e-5 || Math.abs(matrix[15] - 1) > 1e-5) return false;
    const x = [matrix[0], matrix[1], matrix[2]], y = [matrix[4], matrix[5], matrix[6]], z = [matrix[8], matrix[9], matrix[10]];
    return [x, y, z].every(axis => Math.abs(dot(axis, axis) - 1) < 1e-3) &&
      Math.abs(dot(x, y)) < 1e-3 && Math.abs(dot(x, z)) < 1e-3 && Math.abs(dot(y, z)) < 1e-3 && Math.abs(dot(cross(x, y), z) - 1) < 2e-3;
  }
  function tableMatrix(table) {
    if (isRigidMatrix(table.matrix)) {
      const matrix = new Float32Array(table.matrix);
      for (const offset of [0, 4, 8]) for (let axis = 0; axis < 3; axis++) matrix[offset + axis] *= table.scale;
      return matrix;
    }
    const c = Math.cos(table.yaw), s = Math.sin(table.yaw), k = table.scale;
    return new Float32Array([c * k, 0, -s * k, 0, 0, k, 0, 0, s * k, 0, c * k, 0, ...table.position, 1]);
  }
  function inverseTable(table) {
    if (isRigidMatrix(table.matrix)) {
      const source = table.matrix, k = table.scale;
      const matrix = new Float32Array([source[0] / k, source[4] / k, source[8] / k, 0,
        source[1] / k, source[5] / k, source[9] / k, 0, source[2] / k, source[6] / k, source[10] / k, 0, 0, 0, 0, 1]);
      const position = transform(matrix, [source[12], source[13], source[14]], 0);
      matrix[12] = -position[0]; matrix[13] = -position[1]; matrix[14] = -position[2];
      return matrix;
    }
    const c = Math.cos(table.yaw) / table.scale, s = Math.sin(table.yaw) / table.scale;
    const m = new Float32Array([c, 0, s, 0, 0, 1 / table.scale, 0, 0, -s, 0, c, 0, 0, 0, 0, 1]);
    const p = transform(m, table.position, 0); m[12] = -p[0]; m[13] = -p[1]; m[14] = -p[2]; return m;
  }
  function placement(viewerMatrix, floorSpace, scale = 1.2, heightOffset = 0) {
    const head = [viewerMatrix[12], viewerMatrix[13], viewerMatrix[14]];
    const forward = normalize([-viewerMatrix[8], 0, -viewerMatrix[10]]);
    if (Math.hypot(forward[0], forward[2]) < .1) { forward[0] = 0; forward[2] = -1; }
    const distance = Math.max(1.05, scale * .72 + .18);
    return { position: [head[0] + forward[0] * distance, (floorSpace ? clamp(head[1] - .6, .45, 1.1) : head[1] - .6) + heightOffset, head[2] + forward[2] * distance], yaw: Math.atan2(-forward[0], -forward[2]), scale };
  }
  function rayFromMatrix(m) { return { origin: [m[12], m[13], m[14]], direction: normalize([-m[8], -m[9], -m[10]]) }; }
  function desktopRay(nx, ny, eye, target, aspect, fov) {
    const forward = normalize(target.map((v, i) => v - eye[i])), right = normalize(cross(forward, [0, 1, 0])), up = cross(right, forward), t = Math.tan(fov / 2);
    return { origin: eye.slice(), direction: normalize(forward.map((v, i) => v + right[i] * nx * aspect * t + up[i] * ny * t)) };
  }
  function buttons(playing, finished, immersive) {
    const labels = [playing ? 'PAUSE' : 'PLAY', 'STEP', 'RESTART', 'PLACE', 'SIZE -', 'SIZE +', 'LOWER', 'RAISE', 'EXIT'];
    const ids = ['play', 'step', 'restart', 'place', 'smaller', 'larger', 'lower', 'raise', 'exit'];
    return ids.map((id, i) => ({ id, label: labels[i], x: (i % 5 - 2) * .208, z: .59 + Math.floor(i / 5) * .11, width: .19, depth: .085,
      disabled: (id === 'play' && finished) || (id === 'step' && (playing || finished)) || (id === 'exit' && !immersive), active: id === 'play' && playing }));
  }
  // Positive quarter turns follow the yaw convention of tableMatrix.
  function railPoint(point, turns) {
    const [x, y, z] = point;
    switch (turns & 3) {
      case 1: return [z, y, -x];
      case 2: return [-x, y, -z];
      case 3: return [-z, y, x];
      default: return point;
    }
  }
  function faceRail(controls, turns) {
    if (!(turns & 3)) return controls;
    const right = railPoint([1, 0, 0], turns), up = railPoint([0, 0, -1], turns);
    return controls.map(button => {
      // Actor menus already face the viewer in their own frames.
      if (button.frame) return button;
      const center = railPoint([button.x, button.y ?? .015, button.z], turns);
      return { ...button, x: center[0], z: center[2], frame: { center, right, up } };
    });
  }
  function buttonFrame(button) {
    if (!button) return null;
    const frame = button.frame, center = frame?.center || [button.x, button.y ?? .015, button.z];
    const sourceRight = frame?.right || [1, 0, 0], sourceUp = frame?.up || [0, 0, -1];
    const width = frame?.width ?? button.width, height = frame?.height ?? button.depth;
    if (![center, sourceRight, sourceUp].every(v => v?.length === 3 && v.every(Number.isFinite)) ||
        !Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0 || Math.hypot(...sourceRight) < 1e-9) return null;
    const right = normalize(sourceRight), projectedUp = sourceUp.map((v, i) => v - right[i] * dot(sourceUp, right));
    if (Math.hypot(...projectedUp) < 1e-9) return null;
    const up = normalize(projectedUp);
    return { center: [...center], right, up, normal: normalize(cross(right, up)), width, height };
  }
  function heightAt(game, p) { return Math.max(0, game.arena.tiles[Math.round(p.y) * game.arena.width + Math.round(p.x)]?.height || 0); }
  // Offsets are measured from the cell center in game-cell units.
  function surfaceHeight(tile, dx = 0, dy = 0) {
    if (tile.kind !== 'ramp') return Math.max(0, tile.height || 0);
    if (tile.rotation === 90) return clamp(.5 + dx, 0, 1);
    if (tile.rotation === 180) return clamp(.5 + dy, 0, 1);
    if (tile.rotation === 270) return clamp(.5 - dx, 0, 1);
    return clamp(.5 - dy, 0, 1);
  }
  function tileIntersection(origin, direction, tile, x, z, n, aimAtGaps = false) {
    const s = 1 / n, cx = (x - (n - 1) / 2) * s, cz = (z - (n - 1) / 2) * s;
    // Attack drafts may aim through empty cells at a virtual board-height
    // plane. Movement and ordinary surface selection still ignore the void.
    if (tile.kind === 'gap' && !aimAtGaps) return null;
    let nearest = null;
    const accept = t => { if (Number.isFinite(t) && t >= 0 && (nearest === null || t < nearest)) nearest = t; };
    // Ground around narrow barriers remains selectable, but their nearer solid
    // faces occlude machines and cells behind them.
    if (Math.abs(direction[1]) > 1e-9) {
      const t = -origin[1] / direction[1], px = origin[0] + t * direction[0], pz = origin[2] + t * direction[2];
      const hx = tile.kind === 'bridge' && tile.rotation !== 90 ? .3 : .5;
      const hz = tile.kind === 'bridge' && tile.rotation === 90 ? .3 : .5;
      if (Math.abs(px - cx) <= hx * s + 1e-9 && Math.abs(pz - cz) <= hz * s + 1e-9) accept(t);
    }
    if (!['cover', 'pillar', 'platform', 'ramp'].includes(tile.kind)) return nearest;
    const hx = tile.kind === 'cover' ? (tile.rotation === 90 ? .425 : .11) : tile.kind === 'pillar' ? .28 : .5;
    const hz = tile.kind === 'cover' ? (tile.rotation === 90 ? .11 : .425) : tile.kind === 'pillar' ? .28 : .5;
    let near = -Infinity, far = Infinity, valid = true;
    // Clip against a convex terrain volume. The sloped top is a plane, so
    // ramps need no approximation or triangle seam tolerance.
    const clip = (a, b) => {
      if (Math.abs(b) < 1e-9) { if (a < -1e-9) valid = false; return; }
      const t = -a / b;
      if (b > 0) near = Math.max(near, t); else far = Math.min(far, t);
      if (near > far + 1e-9) valid = false;
    };
    clip(origin[0] - cx + hx * s, direction[0]); clip(cx + hx * s - origin[0], -direction[0]);
    clip(origin[2] - cz + hz * s, direction[2]); clip(cz + hz * s - origin[2], -direction[2]);
    clip(origin[1], direction[1]);
    const slopes = tile.kind !== 'ramp' ? [0, 0] : tile.rotation === 90 ? [1, 0] : tile.rotation === 180 ? [0, 1] : tile.rotation === 270 ? [-1, 0] : [0, -1];
    const top = (tile.kind === 'ramp' ? .5 : Math.max(0, tile.height || 0)) * s;
    clip(top + slopes[0] * (origin[0] - cx) + slopes[1] * (origin[2] - cz) - origin[1], slopes[0] * direction[0] + slopes[1] * direction[2] - direction[1]);
    if (valid) accept(near >= 0 ? near : far);
    return nearest;
  }
  function pathPosition(game, path, t) {
    if (!path?.length) return null;
    if (path.length === 1) return { ...path[0], heading: 0 };
    const distances = path.slice(1).map((p, i) => Math.max(.001, Math.hypot(p.x - path[i].x, p.y - path[i].y)));
    let left = clamp(t, 0, 1) * distances.reduce((a, b) => a + b, 0), i = 0;
    while (i < distances.length - 1 && left > distances[i]) left -= distances[i++];
    const progress = clamp(left / distances[i], 0, 1), a = path[i], b = path[i + 1], lerp = (x, y) => x + (y - x) * progress;
    return { x: lerp(a.x, b.x), y: lerp(a.y, b.y), z: lerp(a.z ?? heightAt(game, a), b.z ?? heightAt(game, b)) + (b.jump ? Math.sin(progress * Math.PI) * .85 : 0), heading: Math.atan2(b.y - a.y, b.x - a.x) };
  }
  function machinePose(game, event, progress, unit) {
    const center = (game.arena.width - 1) / 2;
    let position = { ...unit, z: heightAt(game, unit), heading: Math.atan2(center - unit.y, center - unit.x) };
    if (event?.actorId === unit.id) {
      if (progress < .8) { const moving = pathPosition(game, event.path, clamp((progress - .15) / .4, 0, 1)); if (moving) position = { ...position, ...moving }; }
      const aim = event.melee?.to || event.shot?.intendedTo || event.shot?.to;
      if (aim && (progress < .15 || progress >= .55)) position.heading = Math.atan2(aim.y - position.y, aim.x - position.x);
    }
    return position;
  }
  function pick(ray, table, game, controls, event = null, progress = 0, options = {}) {
    if (!ray?.origin?.every(Number.isFinite) || !ray?.direction?.every(Number.isFinite) || ray.origin.length !== 3 || ray.direction.length !== 3 ||
        Math.hypot(...ray.direction) < 1e-9 || !table || !Number.isFinite(table.scale) || table.scale <= 0 ||
        (!isRigidMatrix(table.matrix) && (!table.position?.every(Number.isFinite) || table.position.length !== 3 || !Number.isFinite(table.yaw)))) return null;
    const inverse = inverseTable(table), origin = transform(inverse, ray.origin), direction = normalize(transform(inverse, ray.direction, 0));
    let best = null;
    const accept = (t, id, kind, details) => { if (Number.isFinite(t) && t >= 0 && (!best || t < best.t - 1e-9)) best = { t, id, kind, ...details }; };
    for (const button of controls || []) {
      // Context menus occupy their full visible hit areas even while an action
      // is disabled; selecting them must not accidentally command the board.
      if (button.disabled && !button.contextual) continue;
      const frame = buttonFrame(button); if (!frame) continue;
      const denominator = dot(direction, frame.normal); if (Math.abs(denominator) < 1e-9) continue;
      const t = dot(frame.center.map((v, i) => v - origin[i]), frame.normal) / denominator;
      const local = origin.map((v, i) => v + direction[i] * t - frame.center[i]);
      if (Math.abs(dot(local, frame.right)) <= frame.width / 2 + 1e-9 && Math.abs(dot(local, frame.up)) <= frame.height / 2 + 1e-9)
        accept(t, button.id, 'button', { disabled: !!button.disabled });
    }
    if (game) for (const unit of game.units) {
      if (!unit.alive) continue;
      const n = game.arena.width, position = machinePose(game, event, progress, unit);
      const center = [(position.x - (n - 1) / 2) / n, (position.z + .32) / n, (position.y - (n - 1) / 2) / n];
      const delta = origin.map((v, i) => v - center[i]), b = dot(delta, direction), c = dot(delta, delta) - (.55 / n) ** 2, disc = b * b - c;
      if (disc >= 0) { const near = -b - Math.sqrt(disc); accept(near >= 0 ? near : -b + Math.sqrt(disc), unit.id, 'unit'); }
    }
    if (game && options.cells) {
      const n = game.arena.width;
      game.arena.tiles.forEach((tile, i) => {
        const x = i % n, y = Math.floor(i / n), t = tileIntersection(origin, direction, tile, x, y, n, options.gaps === true);
        if (t !== null) accept(t, `cell-${x}-${y}`, 'cell', { cell: { x, y, z: (origin[1] + direction[1] * t) * n } });
      });
    }
    if (!best) return null;
    const point = transform(tableMatrix(table), origin.map((v, i) => v + direction[i] * best.t));
    return { ...best, point, distance: Math.hypot(...point.map((v, i) => v - ray.origin[i])) };
  }
  class Timeline {
    constructor() { this.reset(null); }
    reset(game) { this.game = game; this.event = null; this.elapsed = 0; }
    accept(event, duration = 2800) { if (!event) return; this.event = event; this.duration = duration; this.elapsed = 0; }
    advance(delta, running, speed = 1) {
      if (!running || !this.event) return;
      this.elapsed += clamp(delta, 0, 100) * speed;
      if (this.elapsed >= this.duration) { this.game = this.event.after; this.event = null; this.elapsed = 0; }
    }
    get progress() { return this.event ? clamp(this.elapsed / this.duration, 0, 1) : 0; }
    get shown() { return !this.event ? this.game : this.progress < .15 ? this.event.before : this.progress < .8 ? this.event.prepared : this.event.after; }
  }
  return Object.freeze({ clamp, identity, multiply, transform, normalize, perspective, lookAt, isRigidMatrix, tableMatrix, inverseTable, placement, rayFromMatrix, desktopRay, buttons, faceRail, railPoint, buttonFrame, surfaceHeight, pathPosition, machinePose, pick, Timeline });
});
