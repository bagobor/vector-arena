/* Deterministic cosmetic machine geometry. No gameplay state or global random use. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MachineModels = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const TYPES = ['pikeman', 'rifleman', 'bombardier'];
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const normal = vector => { const length = Math.hypot(...vector) || 1; return vector.map(value => value / length); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  function random(seed) {
    let state = 2166136261;
    for (const character of seed) state = Math.imul(state ^ character.charCodeAt(0), 16777619);
    return () => {
      state = (state + 0x6D2B79F5) | 0;
      let value = Math.imul(state ^ state >>> 15, 1 | state);
      value ^= value + Math.imul(value ^ value >>> 7, 61 | value);
      return ((value ^ value >>> 14) >>> 0) / 4294967296;
    };
  }
  function freeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  }
  function boundsFor(lines) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    lines.forEach(line => line.points.forEach(point => point.forEach((value, axis) => {
      min[axis] = Math.min(min[axis], value); max[axis] = Math.max(max[axis], value);
    })));
    return { min, max };
  }
  function seedFor(arenaSeed, unit) {
    const player = unit.player ?? (Number.isFinite(unit.playerIndex) ? unit.playerIndex + 1 : 1);
    const id = unit.id || `p${player}-${unit.type}`;
    return `${String(arenaSeed ?? '0')}|${id}|${unit.type}|${player}`;
  }

  function create(type, seed) {
    if (!TYPES.includes(type)) throw new RangeError('Unknown machine type: ' + type);
    seed = String(seed ?? '0');
    const rng = random(type + '|' + seed), lines = [];
    const vary = (value, amount = 0.06) => value * (1 + (rng() * 2 - 1) * amount);
    const add = (points, group, closed = false, width = 1.35, motion) => {
      const line = { points, closed, width, group };
      if (motion) line.motion = motion;
      lines.push(line);
    };
    const box = (min, max, group = 'hull', frontDrop = 0) => {
      const base = [[min[0], min[1], min[2]], [max[0], min[1], min[2]], [max[0], max[1], min[2]], [min[0], max[1], min[2]]];
      const top = base.map(point => [point[0], point[1], max[2] - (point[0] === max[0] ? frontDrop : 0)]);
      add(base, group, true, 1.05); add(top, group, true, 1.65);
      base.forEach((point, index) => add([point, top[index]], group, false, 1.25));
    };
    const cylinder = (from, to, radius, sides, group = 'weapon') => {
      const axis = normal(to.map((value, i) => value - from[i]));
      const u = normal(cross(axis, Math.abs(axis[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1])), v = cross(axis, u);
      const circle = center => Array.from({ length: sides }, (_, index) => {
        const angle = index / sides * Math.PI * 2;
        return center.map((value, i) => value + radius * (u[i] * Math.cos(angle) + v[i] * Math.sin(angle)));
      });
      const a = circle(from), b = circle(to);
      add(a, group, true, 1.1); add(b, group, true, 1.6);
      a.forEach((point, index) => add([point, b[index]], group, false, 1.4));
    };
    const tracks = (length, spread, height) => {
      [-1, 1].forEach(side => {
        const y = side * spread;
        add([[-length + 0.07, y, 0.025], [-length, y, height * 0.5], [-length + 0.07, y, height], [length - 0.07, y, height], [length, y, height * 0.5], [length - 0.07, y, 0.025]], 'drive', true, 1.6);
        [-0.2, 0, 0.2].forEach(x => add([[x, y, 0.04], [x + 0.035, y, height - 0.025]], 'tread', false, 0.95, { kind: 'tread', phase: x * 10 }));
      });
    };
    let weapon, mobility;
    if (type === 'pikeman') {
      const length = vary(0.35), spread = vary(0.31), height = vary(0.34);
      box([-length, -spread * 0.8, 0.1], [length, spread * 0.8, height], 'hull', 0.1);
      tracks(0.42, spread, 0.19);
      box([-0.23, -0.17, height], [0.02, 0.17, height + 0.065], 'detail', 0.035);
      cylinder([0.07, 0, 0.27], [0.8, 0, 0.27], vary(0.035), 4, 'ram');
      const base = [[0.79, -0.075, 0.27], [0.79, 0, 0.345], [0.79, 0.075, 0.27], [0.79, 0, 0.195]], tip = [0.96, 0, 0.27];
      add(base, 'ram', true, 1.2); base.forEach(point => add([point, tip], 'ram', false, 1.5));
      weapon = { mount: [0.07, 0, 0.27], muzzle: tip, axis: [1, 0, 0] }; mobility = 'tracks';
    } else if (type === 'rifleman') {
      const length = vary(0.31), spread = vary(0.22), chassisHeight = vary(0.28);
      box([-length, -spread, 0.12], [length, spread, chassisHeight], 'hull', 0.035);
      box([-0.13, -vary(0.14), chassisHeight], [0.12, vary(0.14), 0.49], 'hull', 0.03);
      const wheelRadius = vary(0.105, 0.04);
      [-0.23, 0.23].forEach(x => [-1, 1].forEach(side => {
        const center = [x, side * (spread + 0.055), wheelRadius + 0.015];
        const ring = Array.from({ length: 6 }, (_, index) => {
          const angle = index / 6 * Math.PI * 2;
          return [center[0] + Math.cos(angle) * wheelRadius, center[1], center[2] + Math.sin(angle) * wheelRadius];
        });
        const motion = { kind: 'wheel', center };
        add(ring, 'wheel', true, 1.4, motion);
        add([[center[0] - wheelRadius, center[1], center[2]], [center[0] + wheelRadius, center[1], center[2]]], 'wheel', false, 0.95, motion);
      }));
      cylinder([0.06, 0, 0.45], [0.78, 0, 0.45], vary(0.025), 4);
      add([[-0.12, 0.12, chassisHeight + 0.04], [-0.12, 0.12, chassisHeight + 0.16]], 'detail', false, 1);
      weapon = { mount: [0.06, 0, 0.45], muzzle: [0.78, 0, 0.45], axis: [1, 0, 0] }; mobility = 'wheels';
    } else {
      const length = vary(0.36), spread = vary(0.25), height = vary(0.27);
      box([-length, -spread, 0.09], [length, spread, height], 'hull', 0.035);
      tracks(0.44, spread + 0.065, 0.19);
      box([-0.22, -0.12, height], [0.02, 0.12, height + 0.1], 'detail');
      const mount = [-0.1, 0, 0.3], muzzle = [0.13, 0, 0.82];
      cylinder(mount, muzzle, vary(0.065), 6);
      [-1, 1].forEach(side => {
        add([[-0.17, side * spread, 0.16], [-0.4, side * 0.43, 0.025], [-0.47, side * 0.43, 0.025]], 'stabilizer', false, 1.35);
        add([[0.16, side * spread, 0.16], [0.4, side * 0.43, 0.025], [0.47, side * 0.43, 0.025]], 'stabilizer', false, 1.35);
      });
      weapon = { mount, muzzle, axis: normal(muzzle.map((value, i) => value - mount[i])) }; mobility = 'tracks';
    }
    const segments = lines.reduce((sum, line) => sum + line.points.length - 1 + Number(line.closed), 0);
    if (segments > 120) throw new Error('Machine geometry exceeds its segment budget.');
    const bounds = boundsFor(lines);
    const bodyBounds = boundsFor(lines.filter(line => type === 'bombardier' || (line.group !== 'weapon' && line.group !== 'ram')));
    return freeze({ type, seed, lines, height: bounds.max[2], bounds, bodyBounds, weapon, mobility, segments });
  }

  function pose(model, options = {}) {
    const drivePhase = Number.isFinite(options.drivePhase) ? options.drivePhase : 0;
    const ramExtension = clamp(Number.isFinite(options.ramExtension) ? options.ramExtension : 0, -model.weapon.muzzle[0], 2);
    const ramLift = clamp(Number.isFinite(options.ramLift) ? options.ramLift : 0, -1, 2);
    const recoil = clamp(Number.isFinite(options.recoil) ? options.recoil : 0, 0, 0.15);
    const lines = model.lines.map(line => ({ ...line, points: line.points.map(original => {
      let point = original.slice();
      if (line.motion?.kind === 'wheel' && drivePhase) {
        const center = line.motion.center, x = point[0] - center[0], z = point[2] - center[2];
        point[0] = center[0] + x * Math.cos(drivePhase) - z * Math.sin(drivePhase);
        point[2] = center[2] + x * Math.sin(drivePhase) + z * Math.cos(drivePhase);
      } else if (line.motion?.kind === 'tread' && drivePhase) point[0] += Math.sin(drivePhase + line.motion.phase) * 0.035;
      if (line.group === 'ram') {
        if (point[0] > 0.5) { point[0] += ramExtension; point[2] += ramLift; }
        point[0] = Math.min(point[0], model.weapon.muzzle[0] + ramExtension);
      }
      if (line.group === 'weapon' && recoil) point = point.map((value, axis) => value - model.weapon.axis[axis] * recoil);
      return point;
    }) }));
    const bounds = boundsFor(lines);
    return { ...model, lines, bounds, height: bounds.max[2] };
  }
  return Object.freeze({ TYPES: Object.freeze(TYPES), create, seedFor, pose });
});
