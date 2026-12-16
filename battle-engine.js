/* Neon Arena Lab — deterministic, dependency-free turn-based AI artillery. */
(function (root, factory) {
  "use strict";
  const generator = typeof module === "object" && module.exports
    ? require("./generator.js") : root.ArenaGenerator;
  const api = factory(generator);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.BattleEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Generator) {
  "use strict";

  if (!Generator) throw new Error("BattleEngine requires ArenaGenerator.");
  const CLASSES = Object.freeze({
    pikeman: Object.freeze({ name: "Pike ram", description: "Armored tracks and a piston-driven pike. Short thrusts stop at cover.", weapon: "Pike", attackType: "melee", maxHp: 150, move: 2, minRange: 1, range: 2, maxRange: 2, damage: 40, radius: 0, armor: 0.45, arcHeight: 0, knockbackResistance: true }),
    rifleman: Object.freeze({ name: "Rifle rover", description: "Wheeled chassis with a rifle turret. One precise line-of-sight shot.", weapon: "Rifle", attackType: "rifle", maxHp: 85, move: 4, minRange: 1, range: 8, maxRange: 8, damage: 32, radius: 0, armor: 0, arcHeight: 0, knockbackResistance: false }),
    bombardier: Object.freeze({ name: "Bomb crawler", description: "Wide tracked chassis with an elevated mortar. Scattered shells; minimum range 4.", weapon: "Mortar", attackType: "bombard", maxHp: 75, move: 3, minRange: 4, range: 10, maxRange: 10, damage: 45, radius: 1.7, armor: 0, arcHeight: 3.2, knockbackResistance: false })
  });
  const STYLES = [
    { name: "Aggressive", damage: 1.2, kill: 70, survival: 0.35, pickup: 0.8, elevation: 1 },
    { name: "Tactical", damage: 1, kill: 85, survival: 0.8, pickup: 1, elevation: 1.8 },
    { name: "Opportunist", damage: 0.95, kill: 115, survival: 0.6, pickup: 1.4, elevation: 1 },
    { name: "Defensive", damage: 0.95, kill: 80, survival: 1.2, pickup: 1.1, elevation: 1.3 }
  ];
  const DIRECTIONS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  const PICKUPS = new Set(["repair", "shield", "overcharge"]);
  const EXPLOSIVE_RADIUS = 2.1, TRIGGER_RADIUS = 0.6;
  const HAND_LIMIT = 4;
  const SKILLS = Object.freeze({
    repair: Object.freeze({ name: "Repair", heal: 40, description: "Restore up to 40 HP to a living friendly unit." }),
    shield: Object.freeze({ name: "Shield", damageMultiplier: 0.5, description: "Halve the next damaging hit on a friendly unit. Does not stack." }),
    empower: Object.freeze({ name: "Empower", damageMultiplier: 1.25, description: "Add 25% to a friendly unit's next attack. Persists until used." })
  });
  const GROUND = Generator.TILES.find(t => t.id === "ground");
  const copy = value => JSON.parse(JSON.stringify(value));
  const point = unit => ({ x: unit.x, y: unit.y });
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const manhattan = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  const inside = (game, p) => p && Number.isInteger(p.x) && Number.isInteger(p.y) &&
    p.x >= 0 && p.y >= 0 && p.x < game.arena.width && p.y < game.arena.height;
  const indexOf = (game, p) => p.y * game.arena.width + p.x;
  const tileAt = (game, p) => inside(game, p) ? game.arena.tiles[indexOf(game, p)] : null;
  const heightAt = (game, p) => { const t = tileAt(game, p); return t ? Math.max(0, t.height) : 0; };
  const unitById = (game, id) => game.units.find(u => u.id === id);
  const living = game => game.units.filter(u => u.alive);
  function tie(seed) {
    let n = 2166136261;
    for (let i = 0; i < seed.length; i++) n = Math.imul(n ^ seed.charCodeAt(i), 16777619);
    return (n >>> 0) / 4294967296;
  }
  function updateRelay(game) {
    if (!game.relay) return;
    const occupants = Array.from(new Set(living(game).filter(u => manhattan(u, game.relay) <= game.relay.radius).map(u => u.player))).sort((a, b) => a - b);
    game.relay.occupants = occupants;
    game.relay.controller = occupants.length === 1 ? occupants[0] : null;
    game.relay.contested = occupants.length > 1;
  }
  function snapshot(game) { const result = copy(game); updateRelay(result); return result; }
  function placeRelay(game) {
    const start = indexOf(game, game.units[0]), found = new Set([start]), queue = [start];
    for (let head = 0; head < queue.length; head++) for (const next of Generator.neighbors(game.arena, queue[head])) {
      if (!found.has(next)) { found.add(next); queue.push(next); }
    }
    const occupied = new Set(game.units.map(u => indexOf(game, u)).concat(game.features.map(f => indexOf(game, f))));
    const cx = (game.arena.width - 1) / 2, cy = (game.arena.height - 1) / 2;
    const candidates = Array.from(found).filter(i => !occupied.has(i) && game.arena.tiles[i].kind !== "bridge");
    const centrality = i => (i % game.arena.width - cx) ** 2 + (Math.floor(i / game.arena.width) - cy) ** 2;
    candidates.sort((a, b) => centrality(a) - centrality(b) || a - b);
    if (!candidates.length) throw new Error("Arena has no free reachable tile for the relay.");
    const i = candidates[0];
    return { x: i % game.arena.width, y: Math.floor(i / game.arena.width), radius: 1, points: game.players.length === 2 ? 1 : 2, controller: null, contested: false, occupants: [] };
  }

  // Shared large-arena transit creates off-relay fighting fronts without speeding units up.
  function placeStaging(game) {
    const arena = game.arena, n = arena.width;
    if (n < 18) return;
    const occupied = new Set(game.units.map(unit => indexOf(game, unit)).concat(game.features.map(feature => indexOf(game, feature))));
    occupied.add(indexOf(game, game.relay));
    const center = game.relay;
    const physical = arena.spawns.slice().sort((a, b) =>
      Math.atan2(a.y - center.y, a.x - center.x) - Math.atan2(b.y - center.y, b.x - center.x) || a.y - b.y || a.x - b.x);
    if (physical.length === 4 && tie(arena.seed + ":staging-pairs") >= 0.5) physical.push(physical.shift());
    const sources = physical.map(spawn => {
      const inward = spawn.x === 1 ? [1, 0] : spawn.x === n - 2 ? [-1, 0] : spawn.y === 1 ? [0, 1] : [0, -1];
      return { spawn, x: spawn.x + inward[0], y: spawn.y + inward[1] };
    });
    if (sources.some(entry => !inside(game, entry) || tileAt(game, entry).kind !== "ground" || occupied.has(indexOf(game, entry)))) return;
    sources.forEach(entry => occupied.add(indexOf(game, entry)));
    const start = indexOf(game, center), connected = new Set([start]), queue = [start];
    for (let head = 0; head < queue.length; head++) for (const next of Generator.neighbors(arena, queue[head])) {
      if (!connected.has(next)) { connected.add(next); queue.push(next); }
    }
    const stagingRadius = n >= 23 && sources.length === 4 ? 6 : 5;
    const candidates = Array.from(connected).map(index => ({ index, x: index % n, y: Math.floor(index / n) }))
      .filter(cell => arena.tiles[cell.index].kind === "ground" && !occupied.has(cell.index) &&
        manhattan(cell, center) >= stagingRadius && manhattan(cell, center) <= stagingRadius + 2 &&
        game.units.every(unit => manhattan(unit, cell) >= 3) && Generator.neighbors(arena, cell.index).length >= 2);
    const actor = { id: "staging-lane-probe", type: "pikeman" };
    const clear = (a, b) => !firstContact(game, actor, { x: a.x, y: a.y, z: 0.45 }, { x: b.x, y: b.y, z: 0.45 });
    const nearby = (a, b) => { const d = manhattan(a, b); return d >= 2 && d <= 3 && clear(a, b); };
    const groups = sources.length === 4 ? [sources.slice(0, 2), sources.slice(2)] : [sources];
    const planned = [];
    for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
      const group = groups[groupIndex];
      let dx = group.reduce((sum, entry) => sum + (entry.spawn.x - center.x), 0);
      let dy = group.reduce((sum, entry) => sum + (entry.spawn.y - center.y), 0);
      if (sources.length !== 4 || Math.abs(dx) + Math.abs(dy) < 0.5) {
        const axis = Math.atan2(group[0].spawn.y - center.y, group[0].spawn.x - center.x);
        const angle = axis + Math.PI / 2 + (tie(arena.seed + ":staging-side") >= 0.5 ? Math.PI : 0);
        dx = Math.cos(angle); dy = Math.sin(angle);
      }
      const norm = Math.abs(dx) + Math.abs(dy) || 1;
      const desired = { x: center.x + dx / norm * (stagingRadius + 0.5), y: center.y + dy / norm * (stagingRadius + 0.5) };
      const order = candidates.filter(cell => !occupied.has(cell.index)).sort((a, b) =>
        distance(a, desired) - distance(b, desired) || a.index - b.index);
      let selected = null, best = Infinity;
      const score = cells => cells.reduce((sum, cell) => sum + distance(cell, desired) +
        (n >= 23 && sources.length === 3 ? (manhattan(cell, center) - 5) * 5 : 0), 0);
      for (const a of order.slice(0, 32)) {
        const neighbors = order.filter(b => b.index !== a.index && nearby(a, b)).slice(0, 12);
        for (const b of neighbors) {
          if (group.length === 2) {
            const value = score([a, b]);
            if (value < best) { selected = [a, b]; best = value; }
          } else {
            const thirds = order.filter(c => c.index !== a.index && c.index !== b.index &&
              manhattan(c, a) <= 4 && manhattan(c, b) <= 4 && (nearby(c, a) || nearby(c, b))).slice(0, 12);
            for (const c of thirds) {
              const value = score([a, b, c]);
              if (value < best) { selected = [a, b, c]; best = value; }
            }
          }
        }
      }
      if (!selected) return; // Do not give only some squads a transit network.
      const available = selected.slice();
      for (const entry of group) {
        available.sort((a, b) => manhattan(a, entry) - manhattan(b, entry) || a.index - b.index);
        const exit = available.shift();
        occupied.add(exit.index); planned.push({ entry, exit });
      }
    }
    const ids = new Set(game.features.map(feature => feature.id));
    for (let i = 0; i < planned.length; i++) {
      const { entry, exit } = planned[i];
      let id = "staging-" + i;
      while (ids.has(id + "-entry") || ids.has(id + "-exit")) id += "x";
      ids.add(id + "-entry"); ids.add(id + "-exit");
      game.features.push(
        { id: id + "-entry", type: "jump", role: "staging", stagingPair: i + 1, stagingEnd: "entry", x: entry.x, y: entry.y, active: true, link: point(exit) },
        { id: id + "-exit", type: "jump", role: "staging", stagingPair: i + 1, stagingEnd: "exit", x: exit.x, y: exit.y, active: true, link: point(entry) });
    }
  }

  function create(arena, options) {
    options = options || {};
    const checked = Generator.validate(arena);
    if (!checked.ok) throw new Error("Cannot start a battle on an invalid arena: " + checked.errors.join(" "));
    const seed = options.seed === undefined ? arena.seed + ":battle" : options.seed;
    const maxTurns = options.maxTurns === undefined ? 160 : options.maxTurns;
    const maxRounds = options.maxRounds === undefined ? 6 : options.maxRounds;
    if (typeof seed !== "string" || !seed.trim() || seed.length > 256) throw new TypeError("Battle seed must be a nonempty string of at most 256 characters.");
    if (!Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > 1000) throw new RangeError("maxTurns must be an integer from 1 to 1000.");
    if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 12) throw new RangeError("maxRounds must be an integer from 1 to 12.");
    const cloned = copy(arena);
    for (const t of cloned.tiles) {
      if (t.kind === "cover") t.durability = 28;
      if (t.kind === "pillar") t.durability = 62;
      if (t.kind === "bridge") t.closed = false;
    }
    const players = cloned.spawns.map((spawn, i) => ({
      id: spawn.player, name: "Squad " + spawn.player, style: STYLES[i].name, score: 0,
      hand: Object.keys(SKILLS).map(type => ({ id: "p" + spawn.player + "-start-" + type, type })), discard: []
    }));
    const units = cloned.spawns.flatMap(spawn => spawn.units.map(u => ({
      id: "p" + spawn.player + "-" + u.type, player: spawn.player, type: u.type,
      x: u.x, y: u.y, hp: CLASSES[u.type].maxHp, maxHp: CLASSES[u.type].maxHp,
      shield: 0, overcharge: false, alive: true, lastActed: -20
    })));
    const game = {
      version: 1, seed, maxTurns, maxRounds, arena: cloned, units, players,
      features: cloned.features.map((f, i) => Object.assign({ id: "f" + i, active: true }, copy(f))),
      turn: 0, round: 1, roundActed: [], activePlayer: players[0].id, status: "running",
      winner: null, endReason: null,
      stats: { attacks: 0, shots: 0, kills: 0, damage: 0, pickups: 0, destroyed: 0, skills: 0, relayPoints: 0 }
    };
    if (cloned.width === 23 && players.length === 4) {
      game.overtimeLimit = 2; game.overtimeRound = 0;
    }
    game.relay = placeRelay(game);
    placeStaging(game);
    updateRelay(game);
    return game;
  }

  function reachable(game, unitOrId) {
    const unit = typeof unitOrId === "string" ? unitById(game, unitOrId) : unitOrId;
    if (!unit || !unit.alive || !CLASSES[unit.type]) return [];
    const budget = CLASSES[unit.type].move, arena = game.arena, width = arena.width;
    const occupied = new Set(living(game).filter(u => u.id !== unit.id).map(u => indexOf(game, u)));
    const start = indexOf(game, unit), best = new Map();
    const queue = [{ index: start, cost: 0, path: [{ x: unit.x, y: unit.y, z: heightAt(game, unit) }] }];
    best.set(start, queue[0]);
    while (queue.length) {
      queue.sort((a, b) => a.cost - b.cost || a.index - b.index);
      const state = queue.shift();
      if (best.get(state.index) !== state || state.cost >= budget) continue;
      const here = { x: state.index % width, y: Math.floor(state.index / width) };
      const choices = Generator.neighbors(arena, state.index).map(i => ({ index: i, cost: 1, jump: false }));
      for (const f of game.features) if (f.active && f.type === "jump" &&
          f.x === here.x && f.y === here.y && f.link && inside(game, f.link)) {
        const landing = tileAt(game, f.link);
        if (landing.walkable && !landing.closed) {
          const jump = { index: indexOf(game, f.link), cost: budget - state.cost, jump: true, jumpType: "pad" };
          if (f.role === "staging") Object.assign(jump, { jumpRole: "staging", stagingPair: f.stagingPair });
          choices.push(jump);
        }
      }
      for (const next of choices) {
        const cost = state.cost + next.cost;
        if (cost > budget || occupied.has(next.index) || (best.has(next.index) && best.get(next.index).cost <= cost)) continue;
        const p = { x: next.index % width, y: Math.floor(next.index / width) };
        const step = Object.assign({ x: p.x, y: p.y, z: heightAt(game, p) },
          next.jump ? { jump: true, jumpType: next.jumpType } : {});
        if (next.jumpRole) Object.assign(step, { jumpRole: next.jumpRole, stagingPair: next.stagingPair });
        const record = { index: next.index, cost, path: state.path.concat(step) };
        best.set(next.index, record); queue.push(record);
      }
    }
    return Array.from(best.values()).map(r => ({
      x: r.index % width, y: Math.floor(r.index / width), cost: r.cost, path: r.path
    })).sort((a, b) => a.cost - b.cost || a.y - b.y || a.x - b.x);
  }

  function checkedSkill(game, selection, playerId) {
    if (selection === undefined || selection === null) return null;
    if (!selection || typeof selection !== "object" || Array.isArray(selection) ||
        typeof selection.cardId !== "string" || typeof selection.targetId !== "string") throw new Error("Choose at most one skill using cardId and targetId.");
    const player = game.players.find(p => p.id === playerId);
    const matching = player.hand.filter(card => card.id === selection.cardId);
    const occurrences = game.players.flatMap(p => p.hand.concat(p.discard)).filter(card => card.id === selection.cardId);
    if (matching.length !== 1 || occurrences.length !== 1 || !SKILLS[matching[0].type]) throw new Error("Skill card is missing, stale, or duplicated.");
    const card = matching[0], target = unitById(game, selection.targetId);
    if (selection.type !== undefined && selection.type !== card.type) throw new Error("Skill type does not match its card.");
    if (!target || !target.alive || target.player !== playerId) throw new Error("Skill target must be a living friendly unit.");
    if (card.type === "repair" && target.hp >= target.maxHp) throw new Error("Repair requires a damaged living unit.");
    if (card.type === "shield" && target.shield) throw new Error("Shield cannot stack.");
    if (card.type === "empower" && target.overcharge) throw new Error("Empower cannot stack.");
    return { player, card, target };
  }
  function applySkillEffect(target, type) {
    if (type === "repair") target.hp = Math.min(target.maxHp, target.hp + SKILLS.repair.heal);
    if (type === "shield") target.shield = 1;
    if (type === "empower") target.overcharge = true;
  }
  function useSkill(game, checked, event) {
    if (!checked) return;
    const { player, card, target } = checked;
    const effect = {
      cardId: card.id, type: card.type, targetId: target.id, player: player.id,
      beforeHp: target.hp, beforeShield: target.shield, beforeEmpower: target.overcharge
    };
    player.hand.splice(player.hand.findIndex(item => item.id === card.id), 1);
    player.discard.push(card);
    applySkillEffect(target, card.type);
    Object.assign(effect, { afterHp: target.hp, afterShield: target.shield, afterEmpower: target.overcharge });
    event.skill = effect; game.stats.skills++;
    event.log.push("Squad " + player.id + " used " + SKILLS[card.type].name + " on " + CLASSES[target.type].name + ".");
  }

  function rangeFor(game, unit, from) {
    return CLASSES[unit.type].range;
  }
  function inWeaponRange(game, actor, from, target) {
    const d = distance(from, target), cls = CLASSES[actor.type];
    return d >= cls.minRange - 1e-9 && d <= rangeFor(game, actor, from) + 1e-9;
  }
  const interpolate = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
  function rayBox(from, to, center, half) {
    let near = 0, far = 1;
    for (const axis of ["x", "y"]) {
      const delta = to[axis] - from[axis];
      if (Math.abs(delta) < 1e-10) {
        if (from[axis] < center[axis] - half || from[axis] > center[axis] + half) return null;
      } else {
        const a = (center[axis] - half - from[axis]) / delta;
        const b = (center[axis] + half - from[axis]) / delta;
        near = Math.max(near, Math.min(a, b)); far = Math.min(far, Math.max(a, b));
        if (near > far + 1e-9) return null;
      }
    }
    return { near: Math.max(0, near), far: Math.min(1, far) };
  }
  function terrainTop(terrain, cell, p) {
    if (terrain.kind !== "ramp") return Math.max(0, terrain.height);
    if (terrain.rotation === 0) return 0.5 - (p.y - cell.y);
    if (terrain.rotation === 90) return 0.5 + (p.x - cell.x);
    if (terrain.rotation === 180) return 0.5 + (p.y - cell.y);
    return 0.5 - (p.x - cell.x);
  }
  function terrainContact(origin, intended, terrain, cell) {
    const interval = rayBox(origin, intended, cell, 0.5);
    if (!interval) return null;
    const entry = interpolate(origin, intended, interval.near);
    const exit = interpolate(origin, intended, interval.far);
    const aboveEntry = entry.z - terrainTop(terrain, cell, entry);
    const aboveExit = exit.z - terrainTop(terrain, cell, exit);
    if (aboveEntry <= 1e-9) return interval.near;
    if (aboveExit > 1e-9) return null;
    // Both the shot and the ramp/flat top are linear over this interval.
    return interval.near + (interval.far - interval.near) * aboveEntry / (aboveEntry - aboveExit);
  }
  function rayCircle(from, to, center, radius) {
    const dx = to.x - from.x, dy = to.y - from.y;
    const ox = from.x - center.x, oy = from.y - center.y;
    const a = dx * dx + dy * dy, b = 2 * (ox * dx + oy * dy);
    const c = ox * ox + oy * oy - radius * radius, discriminant = b * b - 4 * a * c;
    if (a < 1e-12) return c <= 1e-9 ? { near: 0, far: 1 } : null;
    if (discriminant < -1e-9) return null;
    const root = Math.sqrt(Math.max(0, discriminant));
    const near = Math.max(0, (-b - root) / (2 * a));
    const far = Math.min(1, (-b + root) / (2 * a));
    return near <= far + 1e-9 ? { near, far } : null;
  }
  function cylinderContact(origin, intended, center, radius, bottom, top) {
    const interval = rayCircle(origin, intended, center, radius);
    if (!interval) return null;
    const dz = intended.z - origin.z;
    if (Math.abs(dz) < 1e-12) {
      return origin.z >= bottom - 1e-9 && origin.z <= top + 1e-9 ? interval.near : null;
    }
    const a = (bottom - origin.z) / dz, b = (top - origin.z) / dz;
    const near = Math.max(interval.near, Math.min(a, b));
    const far = Math.min(interval.far, Math.max(a, b));
    return near <= far + 1e-9 ? near : null;
  }
  function firstContact(game, actor, origin, intended) {
    let contact = null;
    const consider = candidate => {
      if (candidate.t === null || candidate.t <= 1e-7) return;
      if (!contact || candidate.t < contact.t - 1e-9 ||
          (Math.abs(candidate.t - contact.t) <= 1e-9 && candidate.type === "terrain" && contact.type !== "terrain")) contact = candidate;
    };
    const minX = Math.max(0, Math.floor(Math.min(origin.x, intended.x)));
    const maxX = Math.min(game.arena.width - 1, Math.ceil(Math.max(origin.x, intended.x)));
    const minY = Math.max(0, Math.floor(Math.min(origin.y, intended.y)));
    const maxY = Math.min(game.arena.height - 1, Math.ceil(Math.max(origin.y, intended.y)));
    for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
      const i = y * game.arena.width + x;
      const terrain = game.arena.tiles[i];
      if (terrain.kind !== "cover" && terrain.kind !== "pillar" && terrain.kind !== "platform" && terrain.kind !== "ramp") continue;
      const cell = { x, y };
      // Test the full closed volume, including an origin platform or ramp.
      const t = terrainContact(origin, intended, terrain, cell);
      consider({ t, type: "terrain", index: i, x: cell.x, y: cell.y, kind: terrain.kind });
    }
    for (const unit of living(game)) if (unit.id !== actor.id) {
      const floor = heightAt(game, unit);
      const t = cylinderContact(origin, intended, unit, 0.3, floor - 0.02, floor + 0.95);
      consider({ t, type: "unit", unitId: unit.id, x: unit.x, y: unit.y, kind: "unit" });
    }
    if (CLASSES[actor.type].attackType === "rifle") {
      for (const feature of game.features) if (feature.active && feature.type === "explosive") {
        const floor = heightAt(game, feature);
        const t = cylinderContact(origin, intended, feature, 0.26, floor - 0.02, floor + 0.75);
        consider({ t, type: "explosive", featureId: feature.id, x: feature.x, y: feature.y, kind: "explosive" });
      }
    }
    return contact;
  }
  function attackPreview(game, actor, from, target, realizeScatter) {
    const cls = CLASSES[actor.type], dist = distance(from, target), kind = cls.attackType;
    const origin = { x: from.x, y: from.y, z: heightAt(game, from) + 0.45 };
    const targetTile = tileAt(game, target);
    const targetZ = kind !== "bombard" && (targetTile.kind === "cover" || targetTile.kind === "pillar")
      ? targetTile.height * 0.5 : heightAt(game, target) + (kind === "bombard" ? 0.18 : 0.45);
    const intended = { x: target.x, y: target.y, z: targetZ };
    let endpoint = intended, shot = null, melee = null, blocked = null;
    let hitUnitId = null, hitTileIndex = null, explosiveId = null, scatterRadius = 0;
    if (kind !== "bombard") {
      const contact = firstContact(game, actor, origin, intended);
      if (contact) {
        endpoint = interpolate(origin, intended, contact.t);
        blocked = { x: contact.x, y: contact.y, kind: contact.kind };
        hitUnitId = contact.unitId || null;
        hitTileIndex = contact.index === undefined ? null : contact.index;
        explosiveId = contact.featureId || null;
      }
      if (kind === "melee") melee = { from: origin, to: endpoint, blocked: !!contact && (contact.type !== "unit" || contact.x !== target.x || contact.y !== target.y) };
      else shot = { kind, from: origin, to: endpoint, arcHeight: 0 };
    } else {
      scatterRadius = 0.6 + Math.max(0, Math.min(1, (dist - cls.minRange) / (cls.range - cls.minRange)));
      let landing = Object.assign({}, intended);
      if (realizeScatter) {
        const key = [game.seed, game.turn, actor.id, from.x, from.y, target.x, target.y].join(":");
        const angle = tie(key + ":angle") * Math.PI * 2;
        const offset = scatterRadius * (0.35 + 0.65 * Math.sqrt(tie(key + ":radius")));
        landing.x = Math.max(0, Math.min(game.arena.width - 1, target.x + Math.cos(angle) * offset));
        landing.y = Math.max(0, Math.min(game.arena.height - 1, target.y + Math.sin(angle) * offset));
        const cell = { x: Math.floor(landing.x + 0.5), y: Math.floor(landing.y + 0.5) };
        landing.z = heightAt(game, cell) + 0.18;
      }
      const arc = cls.arcHeight + dist * 0.035, samples = Math.max(8, Math.ceil(distance(from, landing) * 14));
      let stop = 1;
      endpoint = landing;
      for (let s = 1; s <= samples; s++) {
        const t = s / samples, p = interpolate(origin, landing, t);
        p.z += 4 * arc * t * (1 - t);
        const cell = { x: Math.floor(p.x + 0.5), y: Math.floor(p.y + 0.5) };
        if (cell.x === from.x && cell.y === from.y) continue;
        const terrain = tileAt(game, cell);
        if (terrain && (terrain.kind === "cover" || terrain.kind === "pillar" || terrain.kind === "platform" || terrain.kind === "ramp") && p.z <= terrain.height + 0.035) {
          stop = t; endpoint = p; blocked = { x: cell.x, y: cell.y, kind: terrain.kind }; hitTileIndex = indexOf(game, cell); break;
        }
      }
      shot = { kind, from: origin, to: endpoint, arcHeight: arc * stop * stop, intendedTo: intended, intendedArcHeight: arc, scatterRadius };
      const explosive = game.features.find(f => f.active && f.type === "explosive" && distance(f, endpoint) < TRIGGER_RADIUS && Math.abs(endpoint.z - heightAt(game, f)) < 0.75);
      explosiveId = explosive ? explosive.id : null;
    }
    const explosive = explosiveId ? game.features.find(f => f.id === explosiveId) : null;
    return {
      expected: !realizeScatter, attackType: kind, shot, melee, scatterRadius, intendedTarget: intended,
      impact: { kind: explosive ? "explosive" : kind, x: endpoint.x,
        y: endpoint.y, z: endpoint.z,
        radius: explosive ? EXPLOSIVE_RADIUS : cls.radius },
      blocked, hitUnitId, hitTileIndex, explosiveId,
      damage: (explosive ? 36 : cls.damage) * (actor.overcharge ? 1.25 : 1)
    };
  }
  function projectile(game, unitOrId, from, target) {
    const actor = typeof unitOrId === "string" ? unitById(game, unitOrId) : unitOrId;
    if (!actor || !CLASSES[actor.type] || !inside(game, from) || !inside(game, target)) throw new Error("Invalid attack endpoints or actor.");
    return attackPreview(game, actor, from, target, false);
  }
  function areaDamage(game, blast, unit, position, impactX, impactY) {
    const h = heightAt(game, position);
    const separation = Math.hypot(position.x - impactX, position.y - impactY,
      Math.max(0, h - blast.impact.z) * 0.65);
    if (separation > blast.impact.radius) return 0;
    const falloff = Math.max(0.2, 1 - separation / (blast.impact.radius * 1.25));
    return Math.max(1, Math.round(blast.damage * falloff *
      (1 - CLASSES[unit.type].armor) * (unit.shield ? 0.5 : 1)));
  }
  function blastDamage(game, blast, unit, position) {
    position = position || unit;
    if (blast.impact.radius === 0) {
      return blast.hitUnitId === unit.id ? Math.max(1, Math.round(blast.damage * (1 - CLASSES[unit.type].armor) * (unit.shield ? 0.5 : 1))) : 0;
    }
    return areaDamage(game, blast, unit, position, blast.impact.x, blast.impact.y);
  }
  function expectedDamage(game, blast, unit, position) {
    if (blast.attackType !== "bombard" || blast.explosiveId) return blastDamage(game, blast, unit, position);
    const offsets = [[0, 0], [0.65, 0], [-0.65, 0], [0, 0.65], [0, -0.65]];
    // Fixed, seed-independent samples estimate dispersion; AI never inspects the realized offset.
    return Math.round(offsets.reduce((sum, offset) => sum + areaDamage(game, blast, unit, position || unit,
      blast.impact.x + offset[0] * blast.scatterRadius, blast.impact.y + offset[1] * blast.scatterRadius), 0) / offsets.length);
  }
  function featureValue(game, actor, p) {
    const player = game.players.find(item => item.id === actor.player);
    if (player.hand.length >= HAND_LIMIT) return 0;
    let value = 0;
    for (const f of game.features) if (f.active && PICKUPS.has(f.type) && f.x === p.x && f.y === p.y) {
      const type = f.type === "overcharge" ? "empower" : f.type;
      value += player.hand.some(card => card.type === type) ? 10 : 15;
    }
    return value;
  }
  function bridgeFor(game, feature) {
    return feature && feature.link && tileAt(game, feature.link);
  }
  function switchLegal(game, actor, destination, feature) {
    if (!feature || !feature.active || feature.type !== "switch" || manhattan(destination, feature) > 1) return false;
    const bridge = bridgeFor(game, feature);
    if (!bridge || bridge.kind !== "bridge") return false;
    return !living(game).some(u => {
      const pos = u.id === actor.id ? destination : u;
      return pos.x === feature.link.x && pos.y === feature.link.y;
    });
  }
  function positionScore(game, actor, p, enemies, style) {
    const nearest = Math.min(...enemies.map(e => distance(p, e)));
    let threat = 0;
    for (const enemy of enemies) {
      const cls = CLASSES[enemy.type], d = distance(p, enemy);
      if (d <= cls.range + cls.move * 0.4) threat += cls.damage / (3 + d) * (1 - CLASSES[actor.type].armor);
    }
    let cover = 0;
    for (const [dx, dy] of DIRECTIONS) {
      const t = tileAt(game, { x: p.x + dx, y: p.y + dy });
      if (t && (t.kind === "cover" || t.kind === "pillar")) cover++;
    }
    const cls = CLASSES[actor.type];
    const desired = actor.type === "pikeman" ? 1.3 : actor.type === "bombardier" ? 7 : 4.8;
    const deadzone = actor.type === "bombardier" ? Math.max(0, cls.minRange - nearest) * 9 : 0;
    const relayDistance = manhattan(p, game.relay);
    const occupants = new Set(living(game).filter(u => u.id !== actor.id && manhattan(u, game.relay) <= 1).map(u => u.player));
    if (relayDistance <= 1) occupants.add(actor.player);
    const relayValue = relayDistance <= 1 ? (occupants.size === 1 ? 45 : 24) :
      (occupants.has(actor.player) ? 5 - relayDistance * 0.5 : -relayDistance * 2.4);
    return featureValue(game, actor, p) * style.pickup + heightAt(game, p) * 3 * style.elevation +
      cover * style.survival * 0.6 - threat * style.survival * (1.4 - actor.hp / actor.maxHp) -
      Math.abs(nearest - desired) * (actor.type === "pikeman" ? 3.5 : 1.2) - deadzone + relayValue * game.relay.points / 2;
  }
  function planAction(game, player, routes) {
    if (game.status !== "running") return null;
    player = player === undefined ? game.activePlayer : player;
    const actors = living(game).filter(u => u.player === player);
    const enemies = living(game).filter(u => u.player !== player);
    if (!actors.length || !enemies.length) return null;
    const playerIndex = game.players.findIndex(p => p.id === player);
    const style = STYLES[Math.max(0, playerIndex) % STYLES.length];
    const activeSquads = new Set(living(game).map(u => u.player)).size;
    const mostRecentActivation = Math.max(...actors.map(u => u.lastActed));
    let selected = null;
    function consider(candidate) {
      const salt = [game.seed, game.turn, candidate.actorId, candidate.destination.x, candidate.destination.y,
        candidate.action, candidate.target ? candidate.target.x + "," + candidate.target.y : candidate.featureId || ""].join(":");
      candidate.score += tie(salt) * 0.025;
      if (!selected || candidate.score > selected.score) selected = candidate;
    }
    for (const actor of actors) {
      // Give skipped squad members initiative without overriding tactical
      // knockouts. Normalize by living squads so the policy works at 2–4 players.
      const skippedTurns = Math.max(0, (game.turn - actor.lastActed) / activeSquads - 1);
      const repeat = actors.length > 1 && actor.lastActed >= 0 && actor.lastActed === mostRecentActivation;
      const idle = Math.min(48, skippedTurns * 12) - (repeat ? 18 : 0);
      const positions = (routes.get(actor.id) || reachable(game, actor)).map(p => Object.assign({}, p, { merit: positionScore(game, actor, p, enemies, style) }));
      positions.sort((a, b) => b.merit - a.merit || a.cost - b.cost);
      const candidates = positions.slice(0, 16);
      const stay = positions.find(p => p.x === actor.x && p.y === actor.y);
      if (stay && !candidates.includes(stay)) candidates.push(stay);
      for (const p of candidates) {
        const base = p.merit + idle - p.cost * 0.08;
        const common = { actorId: actor.id, destination: { x: p.x, y: p.y }, path: p.path };
        consider(Object.assign({}, common, {
          action: "wait", score: base - 2,
          reason: featureValue(game, actor, p) > 0 ? "Collect a skill card for a future activation." : "Advance toward the relay while keeping useful attack range."
        }));
        const targets = enemies.map(e => ({ x: e.x, y: e.y, id: e.id }));
        for (const f of game.features) if (actor.type !== "pikeman" && f.active && f.type === "explosive" && enemies.some(e => distance(e, f) <= 2.1)) {
          targets.push({ x: f.x, y: f.y, featureId: f.id });
        }
        for (const target of targets) {
          if (!inWeaponRange(game, actor, p, target)) continue;
          const blast = projectile(game, actor, p, target);
          let score = base, enemyDamage = 0, friendlyDamage = 0, kills = 0;
          for (const unit of living(game)) {
            const hit = expectedDamage(game, blast, unit, unit.id === actor.id ? p : unit);
            const damage = Math.min(hit, unit.hp);
            if (unit.player === player) {
              friendlyDamage += damage; score -= damage * 2.2 + (hit >= unit.hp ? 120 : 0);
            } else {
              enemyDamage += damage; score += damage * style.damage;
              if (hit >= unit.hp) { score += style.kill; kills++; }
            }
          }
          if (!enemyDamage) score -= 7;
          if (blast.blocked && (blast.blocked.kind === "cover" || blast.blocked.kind === "pillar")) score += 3;
          consider(Object.assign({}, common, {
            action: "fire", target: { x: target.x, y: target.y }, targetId: target.id || null,
            targetFeatureId: target.featureId || null, score,
            reason: kills ? "Secure a knockout while limiting friendly fire." :
              blast.explosiveId ? "Detonate an exposed explosive cell." :
              friendlyDamage ? "Accept limited splash risk for a stronger hit." :
              enemyDamage ? (actor.type === "pikeman" ? "Close in for a protected pike strike." : actor.type === "rifleman" ? "Find a clear lane for a direct rifle hit." : "Bombard from outside the minimum-range deadzone.") : "Clear an obstructed firing lane."
          }));
        }
        for (const f of game.features) if (switchLegal(game, actor, p, f) &&
            (f.lastUsedTurn === undefined || game.turn - f.lastUsedTurn > game.players.length)) {
          const bridge = bridgeFor(game, f);
          const enemyNear = enemies.some(e => distance(e, f.link) <= 2.5);
          const friendsNear = actors.some(u => u.id !== actor.id && distance(u, f.link) <= 2);
          if (bridge.closed || (enemyNear && !friendsNear)) consider(Object.assign({}, common, {
            action: "use", featureId: f.id, score: base + (bridge.closed ? 9 : 7),
            reason: bridge.closed ? "Reopen a bridge to restore a movement route." : "Retract an empty bridge near the opposition."
          }));
        }
      }
    }
    return selected;
  }
  // Value protection on exposed units, not the first unit inside a broad threat radius.
  function shieldValue(game, target, action) {
    game = Object.assign({}, game, { units: game.units.map(unit => unit.id === action.actorId
      ? Object.assign({}, unit, action.destination) : unit) });
    target = unitById(game, target.id);
    let best = 0;
    for (const enemy of living(game)) {
      if (enemy.player === target.player) continue;
      const cls = CLASSES[enemy.type], d = distance(enemy, target);
      let incoming = 0;
      if (d >= cls.minRange && d <= cls.range) {
        incoming = expectedDamage(game, projectile(game, enemy, enemy, target), target, target);
      } else if (d >= Math.max(0, cls.minRange - cls.move) && d <= cls.range + cls.move) {
        incoming = cls.damage * (1 - CLASSES[target.type].armor) * 0.3;
      }
      const shielded = Math.round(incoming * SKILLS.shield.damageMultiplier);
      const saved = Math.min(target.hp, incoming) - Math.min(target.hp, shielded);
      const savesUnit = incoming >= target.hp && shielded < target.hp;
      const protectsRelay = incoming > 0 && manhattan(target, game.relay) <= game.relay.radius;
      best = Math.max(best, saved + (savesUnit ? 12 : 0) + (protectsRelay ? 4 : 0));
    }
    return best;
  }
  function plan(game, playerId) {
    if (game.status !== "running") return null;
    playerId = playerId === undefined ? game.activePlayer : playerId;
    const player = game.players.find(p => p.id === playerId);
    const allies = living(game).filter(u => u.player === playerId);
    if (!player || !allies.length) return null;
    const routes = new Map(allies.map(u => [u.id, reachable(game, u)]));
    let best = planAction(game, playerId, routes);
    const seen = new Set();
    for (const card of player.hand) for (const target of allies) {
      const key = card.type + ":" + target.id;
      if (seen.has(key)) continue;
      seen.add(key);
      let checked;
      try { checked = checkedSkill(game, { cardId: card.id, targetId: target.id }, playerId); } catch (_) { continue; }
      const preparedTarget = Object.assign({}, target);
      applySkillEffect(preparedTarget, card.type);
      const prepared = Object.assign({}, game, {
        units: game.units.map(u => u.id === target.id ? preparedTarget : u),
        players: game.players.map(p => p.id === playerId ? Object.assign({}, p, { hand: p.hand.filter(item => item.id !== card.id) }) : p)
      });
      const candidate = planAction(prepared, playerId, routes);
      if (!candidate) continue;
      const nearbyThreat = living(game).some(u => u.player !== playerId && distance(u, target) <= CLASSES[u.type].range + CLASSES[u.type].move);
      const value = card.type === "repair" ? (preparedTarget.hp - target.hp) * 0.6 :
        card.type === "shield" ? shieldValue(game, target, candidate) :
          (candidate.actorId === target.id && candidate.action === "fire" ? 0 : nearbyThreat ? 3 : 0);
      candidate.score += value - 5;
      candidate.skill = { cardId: checked.card.id, type: card.type, targetId: target.id };
      if (!best || candidate.score > best.score) best = candidate;
    }
    return best;
  }

  function emptyTransition(game) {
    const before = snapshot(game);
    return {
      before, prepared: null, after: null, actorId: null, player: game.activePlayer,
      reason: "", action: "wait", attackType: null, melee: null, path: [], shot: null, impact: null,
      hits: [], pickups: [], destroyed: [], interaction: null, skill: null, relayAward: null,
      feedback: { title: "Hold", detail: "No action taken.", kind: "wait" }, log: []
    };
  }
  function collectPickup(game, actor, event) {
    const player = game.players.find(p => p.id === actor.player);
    for (const f of game.features) if (f.active && PICKUPS.has(f.type) && f.x === actor.x && f.y === actor.y) {
      if (player.hand.length >= HAND_LIMIT) {
        event.feedback = { title: "Hand full", detail: "Four cards held; the pickup stays on the map.", kind: "pickup" };
        event.log.push("Hand full; skill card remains on the map."); continue;
      }
      const type = f.type === "overcharge" ? "empower" : f.type;
      const card = { id: "pickup-" + f.id, type };
      player.hand.push(card); f.active = false; game.stats.pickups++;
      event.pickups.push({ unitId: actor.id, player: actor.player, cardId: card.id, type, sourceType: f.type, x: f.x, y: f.y });
      event.feedback = { title: SKILLS[type].name + " card collected", detail: "Available at the beginning of a later squad activation.", kind: "pickup" };
      event.log.push("Squad " + actor.player + " collected a " + SKILLS[type].name + " card for a future activation.");
    }
  }
  function resolveBlast(game, actor, blast, event) {
    event.attackType = blast.attackType; event.melee = blast.melee;
    event.shot = blast.shot; event.impact = blast.impact; game.stats.attacks++;
    if (blast.shot) game.stats.shots++;
    if (blast.explosiveId) {
      const f = game.features.find(item => item.id === blast.explosiveId);
      f.active = false;
      event.interaction = { type: "explosive", x: f.x, y: f.y };
      event.log.push("Explosive cell detonated; nearby cells do not chain.");
    }
    for (let i = 0; i < game.arena.tiles.length; i++) {
      const t = game.arena.tiles[i];
      if (t.kind !== "cover" && t.kind !== "pillar") continue;
      const p = { x: i % game.arena.width, y: Math.floor(i / game.arena.width) };
      const d = distance(p, blast.impact), direct = blast.impact.radius === 0;
      if (direct ? i !== blast.hitTileIndex : d > blast.impact.radius) continue;
      const damage = direct ? Math.round(blast.damage) : Math.max(1, Math.round(blast.damage * Math.max(0.2, 1 - d / (blast.impact.radius * 1.25))));
      const before = t.durability === undefined ? (t.kind === "cover" ? 28 : 62) : t.durability;
      t.durability = Math.max(0, before - damage);
      if (t.durability === 0) {
        event.destroyed.push({ x: p.x, y: p.y, kind: t.kind });
        game.arena.tiles[i] = Object.assign({}, copy(GROUND), p, { rubble: true });
        game.stats.destroyed++;
      }
    }
    const pending = [];
    for (const unit of living(game)) {
      const raw = blastDamage(game, blast, unit);
      if (!raw) continue;
      const beforeHp = unit.hp, shielded = unit.shield > 0;
      const damage = Math.min(unit.hp, raw);
      unit.hp -= damage;
      if (shielded) unit.shield = 0;
      if (unit.hp <= 0) {
        unit.hp = 0; unit.alive = false; game.stats.kills++;
        if (unit.player !== actor.player) game.players.find(p => p.id === actor.player).score++;
      }
      game.stats.damage += damage;
      const hit = {
        unitId: unit.id, damage, beforeHp, afterHp: unit.hp,
        from: point(unit), to: point(unit), killed: !unit.alive, shielded
      };
      event.hits.push(hit); pending.push({ unit, hit });
    }
    for (const { unit, hit } of pending) {
      if (!unit.alive || blast.impact.radius === 0 || CLASSES[unit.type].knockbackResistance || hit.shielded) continue;
      let dx = unit.x - blast.impact.x, dy = unit.y - blast.impact.y;
      if (Math.hypot(dx, dy) < 0.1) { dx = unit.x - blast.shot.from.x; dy = unit.y - blast.shot.from.y; }
      if (!dx && !dy) continue;
      const destination = {
        x: unit.x + (Math.abs(dx) >= Math.abs(dy) ? Math.sign(dx) : 0),
        y: unit.y + (Math.abs(dy) > Math.abs(dx) ? Math.sign(dy) : 0)
      };
      if (!inside(game, destination) || !Generator.neighbors(game.arena, indexOf(game, unit)).includes(indexOf(game, destination)) ||
          living(game).some(other => other.id !== unit.id && other.x === destination.x && other.y === destination.y)) continue;
      unit.x = destination.x; unit.y = destination.y; hit.to = point(unit);
    }
    const damage = event.hits.reduce((sum, hit) => sum + hit.damage, 0);
    const enemyKills = event.hits.filter(hit => hit.killed && unitById(game, hit.unitId).player !== actor.player).length;
    const friendly = event.hits.some(hit => unitById(game, hit.unitId).player === actor.player);
    const shields = event.hits.some(hit => hit.shielded);
    const terrainBlock = blast.blocked && blast.blocked.kind !== "unit" && blast.blocked.kind !== "explosive";
    const scattered = blast.attackType === "bombard" ? distance(blast.shot.to, blast.intendedTarget).toFixed(1) + " cells from aim. " : "";
    if (enemyKills) {
      event.feedback = { title: "Knockout · +" + enemyKills + (enemyKills === 1 ? " point" : " points"), detail: damage + " actual damage." + (friendly ? " Friendly fire also occurred." : ""), kind: "knockout" };
    } else if (damage) {
      const intercepted = blast.hitUnitId && (blast.blocked.x !== blast.intendedTarget.x || blast.blocked.y !== blast.intendedTarget.y);
      event.feedback = { title: "Hit · " + damage + " damage", detail: CLASSES[actor.type].weapon + " hit " + event.hits.length + (event.hits.length === 1 ? " unit. " : " units. ") + (intercepted ? "First unit in the lane intercepted the attack. " : "") + (friendly ? "Friendly fire. " : "") + (shields ? "Shield reduced the hit. " : "") + scattered, kind: "hit" };
    } else if (event.destroyed.length) {
      event.feedback = { title: "Terrain destroyed", detail: "0 unit damage; " + event.destroyed.length + " obstacle removed.", kind: "terrain" };
    } else if (terrainBlock) {
      event.feedback = { title: "Blocked by " + blast.blocked.kind, detail: "0 unit damage. The attack stopped at solid terrain.", kind: "blocked" };
    } else {
      event.feedback = { title: "Miss · 0 damage", detail: scattered + (blast.explosiveId ? "Cell detonated, but no unit was in its blast." : "No unit was hit."), kind: "miss" };
    }
    actor.overcharge = false;
    event.log.push(CLASSES[actor.type].name + (blast.attackType === "melee" ? " struck: " : " fired: ") + damage + " damage" +
      (event.hits.some(h => h.killed) ? ", knockout." : "."));
  }
  function scoreResult(game, alivePlayers, reasonPrefix) {
    const scores = alivePlayers.map(p => ({ player: p.id, score: p.score })).sort((a, b) => b.score - a.score || a.player - b.player);
    const draw = !scores.length || (scores.length > 1 && scores[0].score === scores[1].score);
    game.status = "finished"; game.winner = draw ? null : scores[0].player;
    game.endReason = reasonPrefix + (draw ? "-draw" : "-score");
    game.adjudication = scores;
  }
  function finishTurn(game, actor, event) {
    actor.lastActed = game.turn;
    game.turn++;
    if (!game.roundActed.includes(actor.player)) game.roundActed.push(actor.player);
    const alivePlayers = game.players.filter(p => game.units.some(u => u.alive && u.player === p.id));
    updateRelay(game);
    const roundComplete = alivePlayers.every(p => game.roundActed.includes(p.id));
    if (roundComplete && game.relay.controller !== null) {
      const controller = alivePlayers.find(p => p.id === game.relay.controller);
      if (controller) {
        controller.score += game.relay.points; game.stats.relayPoints += game.relay.points;
        event.relayAward = { player: controller.id, points: game.relay.points, round: game.round };
        event.log.push("Squad " + controller.id + " controls the relay at round " + game.round + " end: +" + game.relay.points + " points.");
      }
    }
    if (alivePlayers.length <= 1) {
      game.status = "finished"; game.winner = alivePlayers.length ? alivePlayers[0].id : null;
      game.endReason = alivePlayers.length ? "last-squad-standing" : "mutual-destruction";
    } else if (roundComplete && game.round >= game.maxRounds) {
      const extraRounds = Math.max(0, game.round - game.maxRounds);
      const limit = game.overtimeLimit || 0;
      const highest = Math.max(...alivePlayers.map(player => player.score));
      const tied = alivePlayers.filter(player => player.score === highest).length > 1;
      if (limit && game.turn >= game.maxTurns) {
        scoreResult(game, alivePlayers, "turn-limit");
      } else if (tied && extraRounds < limit) {
        event.overtime = { round: extraRounds + 1, limit };
        event.log.push("Leading scores tied. Overtime round " + event.overtime.round + " of " + limit + ": every surviving squad gets one activation.");
      } else {
        scoreResult(game, alivePlayers, extraRounds ? "overtime" : "round-limit");
      }
    } else if (game.turn >= game.maxTurns) {
      scoreResult(game, alivePlayers, "turn-limit");
    }
    if (game.status === "finished") {
      event.log.push(game.winner === null ? "Match ended in a draw (" + game.endReason + ")." :
        "Squad " + game.winner + " wins (" + game.endReason + ").");
    } else {
      if (roundComplete) {
        game.round++; game.roundActed = [];
        if (game.overtimeLimit) game.overtimeRound = Math.max(0, game.round - game.maxRounds);
      }
      game.activePlayer = alivePlayers.find(p => !game.roundActed.includes(p.id)).id;
    }
    event.after = snapshot(game);
    return event;
  }

  function checkedPlan(game, decision) {
    if (game.status !== "running") throw new Error("Match already finished.");
    if (!decision || typeof decision !== "object") throw new Error("A turn decision is required.");
    const actor = unitById(game, decision.actorId);
    if (!actor || !actor.alive || actor.player !== game.activePlayer) throw new Error("Actor must be a living unit of the active player.");
    if (game.roundActed.includes(actor.player)) throw new Error("This squad has already activated in the current round.");
    if (Object.prototype.hasOwnProperty.call(decision, "skills")) throw new Error("Choose at most one beginning-of-turn skill.");
    const skill = checkedSkill(game, decision.skill, actor.player);
    if (!["fire", "use", "wait"].includes(decision.action)) throw new Error("Unknown action.");
    if (!inside(game, decision.destination)) throw new Error("Destination must be an arena cell.");
    const route = reachable(game, actor).find(p => p.x === decision.destination.x && p.y === decision.destination.y);
    if (!route) throw new Error("Destination is occupied or outside the actor's legal movement range.");
    const target = decision.target;
    let feature = null;
    if (decision.action === "fire" && (!inside(game, target) || !inWeaponRange(game, actor, decision.destination, target))) {
      throw new Error("Attack target must be an arena cell within the weapon's minimum and maximum range.");
    }
    if (decision.action === "use") {
      feature = game.features.find(f => f.id === decision.featureId);
      if (!switchLegal(game, actor, decision.destination, feature)) throw new Error("Switch requires adjacent access and an unoccupied linked bridge.");
    }
    return { actor, skill, route, feature };
  }

  // Run the normal damage and displacement rules on the detached draft, at nominal aim.
  function projectAttack(game, actor, target) {
    const blast = attackPreview(game, actor, actor, target, false);
    const uncertain = blast.attackType === "bombard";
    const contact = blast.blocked;
    const intercepted = !!contact && (contact.x !== target.x || contact.y !== target.y ||
      (!uncertain && living(game).some(unit => unit.x === target.x && unit.y === target.y && unit.id !== blast.hitUnitId)));
    const risks = new Set();
    if (uncertain) {
      // Warn about possible splash outside the nominal circle without sampling the next shot.
      const explosives = game.features.filter(f => f.active && f.type === "explosive" &&
        distance(f, target) < blast.scatterRadius + TRIGGER_RADIUS);
      for (const ally of living(game)) if (ally.player === actor.player &&
          (distance(ally, target) <= CLASSES[actor.type].radius + blast.scatterRadius ||
           explosives.some(f => distance(ally, f) < EXPLOSIVE_RADIUS + TRIGGER_RADIUS &&
             distance(ally, target) <= EXPLOSIVE_RADIUS + blast.scatterRadius))) risks.add(ally.id);
    }
    const event = { hits: [], destroyed: [], log: [] };
    resolveBlast(game, actor, blast, event);
    for (const hit of event.hits) {
      hit.friendly = unitById(game, hit.unitId).player === actor.player;
      if (hit.friendly) risks.add(hit.unitId);
    }
    return { ...blast, uncertain, intercepted, obstructionKind: intercepted ? contact.kind : null,
      hits: event.hits, destroyed: event.destroyed, friendlyRiskIds: [...risks] };
  }

  function previewPlan(game, decision) {
    const { actor, skill, route, feature } = checkedPlan(game, decision);
    const draft = copy(game), simulatedActor = unitById(draft, actor.id);
    let skillPreview = null;
    if (skill) {
      const target = unitById(draft, skill.target.id);
      skillPreview = { cardId: skill.card.id, type: skill.card.type, targetId: target.id,
        beforeHp: target.hp, beforeShield: target.shield, beforeEmpower: target.overcharge };
      applySkillEffect(target, skill.card.type);
      Object.assign(skillPreview, { afterHp: target.hp, afterShield: target.shield, afterEmpower: target.overcharge });
    }
    simulatedActor.x = decision.destination.x; simulatedActor.y = decision.destination.y;
    return {
      actorId: actor.id, player: actor.player, destination: copy(decision.destination), action: decision.action,
      route: copy(route), skill: skillPreview,
      attack: decision.action === "fire" ? projectAttack(draft, simulatedActor, decision.target) : null,
      interaction: feature ? { featureId: feature.id,
        type: bridgeFor(game, feature).closed ? "bridge-open" : "bridge-close", target: copy(feature.link) } : null
    };
  }

  function movementHints(game, actor, routes, canCollect) {
    const units = living(game), enemies = units.filter(unit => unit.player !== actor.player);
    const onRelay = cell => game.relay && manhattan(cell, game.relay) <= game.relay.radius;
    const relayAction = enemies.some(onRelay) ? "contest" : units.some(onRelay) ? "hold" : "capture";
    const pickups = canCollect ? game.features.filter(f => f.active && PICKUPS.has(f.type)) : [];
    return routes.map(route => {
      const pickup = pickups.find(f => f.x === route.x && f.y === route.y);
      const targets = [];
      for (const enemy of enemies) {
        if (!inWeaponRange(game, actor, route, enemy)) continue;
        const blast = attackPreview(game, actor, route, enemy, false);
        if (blast.attackType === "bombard" ? !blast.blocked : blast.hitUnitId === enemy.id) targets.push(enemy.id);
      }
      return { x: route.x, y: route.y, targets, relay: onRelay(route) ? relayAction : null,
        pickup: pickup ? (pickup.type === "overcharge" ? "empower" : pickup.type) : null };
    });
  }

  // Incomplete plans still expose legal choices, without changing match state.
  function humanOptions(game, draft = {}) {
    const result = { turn: game.turn, player: game.activePlayer, actorId: null, destination: null,
      routes: [], moveHints: [], attackTargets: [], attackCells: [], switches: [], cards: [], preview: null, error: null, canCommit: false };
    try {
      if (game.status !== "running") throw new Error("Match already finished.");
      const owner = game.players.find(player => player.id === game.activePlayer);
      result.cards = owner.hand.map(card => ({ id: card.id, type: card.type,
        targetIds: living(game).filter(unit => unit.player === owner.id).filter(unit => {
          try { checkedSkill(game, { cardId: card.id, targetId: unit.id }, owner.id); return true; }
          catch (_) { return false; }
        }).map(unit => unit.id) }));
      if (!draft || typeof draft !== "object" || Array.isArray(draft)) throw new Error("A turn decision is required.");
      if (Object.prototype.hasOwnProperty.call(draft, "skills")) throw new Error("Choose at most one beginning-of-turn skill.");
      if (!draft.actorId) return result;
      const actor = unitById(game, draft.actorId);
      if (!actor || !actor.alive || actor.player !== game.activePlayer) throw new Error("Actor must be a living unit of the active player.");
      const skill = checkedSkill(game, draft.skill, actor.player);
      result.actorId = actor.id; result.routes = reachable(game, actor);
      result.moveHints = movementHints(game, actor, result.routes, owner.hand.length - (skill ? 1 : 0) < HAND_LIMIT);
      const destination = draft.destination === undefined ? point(actor) : draft.destination;
      if (!inside(game, destination)) throw new Error("Destination must be an arena cell.");
      const hint = result.moveHints.find(cell => cell.x === destination.x && cell.y === destination.y);
      if (!hint) throw new Error("Destination is occupied or outside the actor's legal movement range.");
      result.destination = point(destination);
      result.attackTargets = hint.targets.slice();
      for (let y = 0; y < game.arena.height; y++) for (let x = 0; x < game.arena.width; x++) {
        const target = { x, y };
        if (inWeaponRange(game, actor, destination, target)) result.attackCells.push(target);
      }
      result.switches = game.features.filter(feature => switchLegal(game, actor, destination, feature))
        .map(feature => ({ id: feature.id, x: feature.x, y: feature.y }));
      result.preview = previewPlan(game, { ...draft, destination, action: draft.action === undefined ? "wait" : draft.action });
      result.canCommit = true;
    } catch (error) { result.error = error.message; }
    return result;
  }

  function applyPlan(game, decision) {
    if (game.status !== "running") {
      const event = emptyTransition(game);
      event.reason = "Match already finished."; event.prepared = snapshot(game); event.after = snapshot(game); return event;
    }
    const { actor, skill, route, feature } = checkedPlan(game, decision);
    const target = decision.target;
    // All rejection checks precede the first mutation.
    const event = emptyTransition(game);
    event.actorId = actor.id; event.player = actor.player; event.action = decision.action;
    event.reason = decision.reason || (decision.action === "fire" ? "Fire at the chosen target." :
      decision.action === "use" ? "Operate the bridge switch." : "Reposition or hold.");
    event.path = copy(route.path);
    useSkill(game, skill, event);
    event.prepared = snapshot(game);
    actor.x = decision.destination.x; actor.y = decision.destination.y;
    if (route.path.some(p => p.jumpType === "pad")) {
      const end = route.path[route.path.length - 1];
      const entry = route.path[route.path.length - 2];
      event.interaction = { type: "jump", x: entry.x, y: entry.y, target: { x: end.x, y: end.y } };
      if (end.jumpRole === "staging") Object.assign(event.interaction, { role: "staging", stagingPair: end.stagingPair });
      event.log.push(CLASSES[actor.type].name + (end.jumpRole === "staging" ? " used staging link " + String.fromCharCode(64 + end.stagingPair) + "." : " used a jump pad."));
    }
    collectPickup(game, actor, event);
    if (decision.action === "fire") {
      resolveBlast(game, actor, attackPreview(game, actor, actor, target, true), event);
    } else if (decision.action === "use") {
      const bridge = bridgeFor(game, feature);
      bridge.closed = !bridge.closed; bridge.walkable = !bridge.closed;
      feature.lastUsedTurn = game.turn;
      event.interaction = {
        type: bridge.closed ? "bridge-close" : "bridge-open",
        x: feature.x, y: feature.y, target: copy(feature.link)
      };
      event.feedback = { title: "Bridge " + (bridge.closed ? "retracted" : "opened"), detail: "The linked route changed; no attack was made.", kind: "interaction" };
      event.log.push("Bridge " + (bridge.closed ? "retracted" : "opened") + ".");
    } else if (!event.pickups.length && !event.interaction) {
      if (event.feedback.kind !== "pickup") event.feedback = {
        title: route.cost ? "Repositioned" : "Held position",
        detail: route.cost ? "Movement complete. No attack made." : "No attack made this activation.", kind: route.cost ? "move" : "wait"
      };
      event.log.push(CLASSES[actor.type].name + (route.cost ? " repositioned." : " held position."));
    } else if (decision.action === "wait" && event.interaction && !event.pickups.length) {
      event.feedback = { title: "Jump pad used", detail: "Arrived at the linked landing tile; no attack made.", kind: "interaction" };
    }
    return finishTurn(game, actor, event);
  }
  function nextTurn(game) {
    if (game.status !== "running") return applyPlan(game, null);
    const decision = plan(game);
    if (decision) return applyPlan(game, decision);
    const alivePlayers = game.players.filter(p => game.units.some(u => u.alive && u.player === p.id));
    const event = emptyTransition(game);
    if (alivePlayers.length <= 1) {
      game.status = "finished"; game.winner = alivePlayers.length ? alivePlayers[0].id : null;
      game.endReason = alivePlayers.length ? "last-squad-standing" : "mutual-destruction";
      event.reason = "Only one squad remains."; event.prepared = snapshot(game); event.after = snapshot(game); return event;
    }
    throw new Error("Active player has no legal actor; battle state is invalid.");
  }
  function validate(game) {
    const errors = [];
    const fail = message => { if (!errors.includes(message)) errors.push(message); };
    if (!game || !game.arena || !Array.isArray(game.arena.tiles) ||
        game.arena.tiles.length !== game.arena.width * game.arena.height) {
      return { ok: false, errors: ["Battle requires a complete arena."] };
    }
    if (!Array.isArray(game.players) || !Array.isArray(game.units) || !Array.isArray(game.features)) {
      return { ok: false, errors: ["Battle players, units, and features must be arrays."] };
    }
    const playerIds = new Set(game.players.map(p => p.id));
    const ids = new Set(), occupied = new Set();
    if (playerIds.size !== game.players.length || game.players.length < 2 || game.players.length > 4) fail("Player identifiers must be unique for two to four squads.");
    const cardIds = new Set();
    for (const player of game.players) {
      if (!Number.isInteger(player.score) || player.score < 0) fail("Player scores must be nonnegative integers.");
      if (!Array.isArray(player.hand) || !Array.isArray(player.discard) || player.hand.length > HAND_LIMIT) { fail("Invalid player hand or discard."); continue; }
      for (const card of player.hand.concat(player.discard)) {
        if (!card || typeof card.id !== "string" || !card.id || !SKILLS[card.type] || cardIds.has(card.id)) fail("Invalid or duplicate skill card.");
        else cardIds.add(card.id);
      }
    }
    for (const u of game.units) {
      if (!u || !CLASSES[u.type] || !playerIds.has(u.player) || typeof u.id !== "string" || ids.has(u.id)) {
        fail("Invalid or duplicate unit."); continue;
      }
      ids.add(u.id);
      if (!Number.isFinite(u.hp) || u.hp < 0 || u.hp > u.maxHp || u.maxHp !== CLASSES[u.type].maxHp || u.alive !== (u.hp > 0)) fail("Unit health and life state disagree.");
      if (![0, 1].includes(u.shield) || typeof u.overcharge !== "boolean") fail("Invalid unit powerup state.");
      if (!inside(game, u)) { fail("Unit lies outside arena bounds."); continue; }
      if (u.alive) {
        const t = tileAt(game, u), i = indexOf(game, u);
        if (!t.walkable || t.closed) fail("A living unit occupies impassable terrain.");
        if (occupied.has(i)) fail("Living units overlap.");
        occupied.add(i);
      }
    }
    if (!game.relay || game.relay.points !== (game.players.length === 2 ? 1 : 2)) fail("Relay reward must match the squad count.");
    const featureIds = new Set();
    for (const f of game.features) {
      if (!f || typeof f.id !== "string" || featureIds.has(f.id) || !inside(game, f) ||
          !["repair", "shield", "overcharge", "explosive", "switch", "jump"].includes(f.type) || typeof f.active !== "boolean") {
        fail("Invalid or duplicate feature."); continue;
      }
      featureIds.add(f.id);
      if (f.link && !inside(game, f.link)) fail("Feature link lies outside the arena.");
      if (f.role === "staging") {
        const pair = game.features.filter(other => other && other.role === "staging" && other.stagingPair === f.stagingPair);
        const mate = pair.find(other => other.id !== f.id);
        if (f.type !== "jump" || !Number.isInteger(f.stagingPair) || f.stagingPair < 1 || f.stagingPair > game.players.length ||
            !["entry", "exit"].includes(f.stagingEnd) || pair.length !== 2 || !mate || mate.stagingEnd === f.stagingEnd ||
            !f.link || f.link.x !== mate.x || f.link.y !== mate.y || !mate.link || mate.link.x !== f.x || mate.link.y !== f.y ||
            mate.active !== f.active) fail("Staging links require one reciprocal entry/exit pair.");
        if (f.stagingEnd === "exit" && manhattan(f, game.relay) < 5) fail("Staging exits must stay away from relay control.");
      }
    }
    const expectedOvertime = game.arena.width === 23 && game.players.length === 4 ? 2 : 0;
    const overtimeLimit = game.overtimeLimit === undefined ? 0 : game.overtimeLimit;
    const overtimeRound = game.overtimeRound === undefined ? 0 : game.overtimeRound;
    if (overtimeLimit !== expectedOvertime || !Number.isInteger(overtimeRound) ||
        overtimeRound < 0 || overtimeRound > overtimeLimit ||
        overtimeRound !== Math.max(0, game.round - game.maxRounds)) fail("Invalid overtime state.");
    if (!Number.isInteger(game.turn) || game.turn < 0 || game.turn > game.maxTurns ||
        !Number.isInteger(game.round) || game.round < 1 || game.round > game.maxRounds + overtimeLimit ||
        !Number.isInteger(game.maxRounds) || game.maxRounds < 1 || game.maxRounds > 12) fail("Invalid turn or round counter.");
    if (!Array.isArray(game.roundActed) || new Set(game.roundActed).size !== game.roundActed.length || game.roundActed.some(id => !playerIds.has(id))) fail("Invalid round activation record.");
    if (!inside(game, game.relay) || game.relay.radius !== 1 || !tileAt(game, game.relay).walkable) fail("Relay must be on a walkable arena cell with radius one.");
    if (!["running", "finished"].includes(game.status)) fail("Invalid match status.");
    if (game.status === "running" && (!game.units.some(u => u.alive && u.player === game.activePlayer) || game.roundActed.includes(game.activePlayer) || game.winner !== null || game.endReason !== null)) {
      fail("Running battle requires a living active squad and no result.");
    }
    if (game.status === "finished" && ((game.winner !== null && (!playerIds.has(game.winner) || !game.units.some(u => u.alive && u.player === game.winner))) || !game.endReason)) fail("Finished battle needs a living eligible winner or a draw.");
    if (!game.stats || ["attacks", "shots", "kills", "damage", "pickups", "destroyed", "skills", "relayPoints"].some(k => !Number.isFinite(game.stats[k]) || game.stats[k] < 0) || game.stats.shots > game.stats.attacks) fail("Invalid battle statistics.");
    return { ok: errors.length === 0, errors };
  }
  return Object.freeze({ CLASSES, SKILLS, HAND_LIMIT, create, snapshot, nextTurn, applyPlan, validate, reachable, plan, projectile, previewPlan, humanOptions });
});
