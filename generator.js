/* Neon Arena Lab — dependency-free, seeded simple-tiled Wave Function Collapse. */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.ArenaGenerator = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  const OPP = [2, 3, 0, 1];
  const TYPES = ["pikeman", "rifleman", "bombardier"];
  const FEATURE_TYPES = ["repair", "shield", "overcharge", "explosive", "switch", "jump"];
  const DEFAULTS = Object.freeze({
    players: 4, size: 18, seed: "NEON-2049", obstacles: 0.55, elevation: 0.55, features: true
  });
  function tile(id, name, kind, height, walkable, rotation, edges, weight) {
    return Object.freeze({ id, name, kind, height, walkable, rotation, edges: Object.freeze(edges), weight });
  }
  const TILES = Object.freeze([
    tile("ground", "Ground", "ground", 0, true, 0, [0, 0, 0, 0], 6),
    tile("cover_ns", "Barricade", "cover", 0.45, false, 0, [null, null, null, null], 2),
    tile("cover_ew", "Barricade", "cover", 0.45, false, 90, [null, null, null, null], 2),
    tile("pillar", "Pillar", "pillar", 1.7, false, 0, [null, null, null, null], 1),
    tile("gap", "Gap", "gap", -0.25, false, 0, [null, null, null, null], 1),
    tile("platform", "Raised platform", "platform", 1, true, 0, [1, 1, 1, 1], 1),
    tile("ramp_n", "Ramp north", "ramp", 0.5, true, 0, [1, null, 0, null], 1),
    tile("ramp_e", "Ramp east", "ramp", 0.5, true, 90, [null, 1, null, 0], 1),
    tile("ramp_s", "Ramp south", "ramp", 0.5, true, 180, [0, null, 1, null], 1),
    tile("ramp_w", "Ramp west", "ramp", 0.5, true, 270, [null, 0, null, 1], 1),
    tile("bridge_ns", "Bridge north–south", "bridge", 0, true, 0, [0, null, 0, null], 1),
    tile("bridge_ew", "Bridge east–west", "bridge", 0, true, 90, [null, 0, null, 0], 1)
  ]);
  const BY_ID = Object.fromEntries(TILES.map((t, i) => [t.id, i]));
  const GROUND = BY_ID.ground;

  function normalize(options) {
    if (options !== undefined && (options === null || typeof options !== "object" || Array.isArray(options))) {
      throw new TypeError("Generator options must be an object.");
    }
    const config = Object.assign({}, DEFAULTS, options || {});
    if (![2, 3, 4].includes(config.players)) throw new RangeError("players must be 2, 3, or 4.");
    if (![11, 13, 15, 18, 19, 23].includes(config.size)) throw new RangeError("size must be 11, 13, 15, 18, 19, or 23.");
    if (typeof config.seed !== "string" || !config.seed.trim() || config.seed.length > 128) {
      throw new TypeError("seed must be a nonempty string of at most 128 characters.");
    }
    for (const name of ["obstacles", "elevation"]) {
      if (typeof config[name] !== "number" || !Number.isFinite(config[name]) || config[name] < 0 || config[name] > 1) {
        throw new RangeError(name + " must be a finite number from 0 to 1.");
      }
    }
    if (typeof config.features !== "boolean") throw new TypeError("features must be true or false.");
    return {
      players: config.players, size: config.size, seed: config.seed,
      obstacles: config.obstacles, elevation: config.elevation, features: config.features
    };
  }
  function random(seed) {
    let state = 2166136261;
    for (let i = 0; i < seed.length; i++) state = Math.imul(state ^ seed.charCodeAt(i), 16777619);
    return function () {
      state = (state + 0x6D2B79F5) | 0;
      let n = Math.imul(state ^ (state >>> 15), 1 | state);
      n ^= n + Math.imul(n ^ (n >>> 7), 61 | n);
      return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shuffle(values, rng) {
    for (let i = values.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [values[i], values[j]] = [values[j], values[i]];
    }
    return values;
  }
  function direction(dir) {
    if (typeof dir === "string") dir = ({ N: 0, E: 1, S: 2, W: 3, north: 0, east: 1, south: 2, west: 3 })[dir];
    if (!Number.isInteger(dir) || dir < 0 || dir > 3) throw new RangeError("direction must be 0..3 or N/E/S/W.");
    return dir;
  }
  function resolve(t) {
    if (typeof t === "string") return TILES[BY_ID[t]];
    if (typeof t === "number") return TILES[t];
    return t;
  }
  function surface(t, d) {
    const edges = t.edges || (TILES[BY_ID[t.id]] || {}).edges;
    return edges ? edges[d] : (t.walkable ? t.height : null);
  }
  function mandatoryEdge(t, d) {
    return (t.kind === "ramp" || t.kind === "bridge") && surface(t, d) !== null;
  }
  function isCompatible(a, b, dir) {
    a = resolve(a); b = resolve(b); dir = direction(dir);
    if (!a || !b) return false;
    const opposite = OPP[dir];
    const aa = surface(a, dir), bb = surface(b, opposite);
    // Ramp and bridge endpoints must meet walkable surfaces at exactly the same height.
    // Ordinary flat height changes are legal cliffs, but are not traversable.
    if (mandatoryEdge(a, dir) || mandatoryEdge(b, opposite)) {
      if (!a.walkable || !b.walkable || aa === null || bb === null || aa !== bb) return false;
    }
    // Avoid featureless runs of identical tall / narrow obstructions.
    if (a.kind === "pillar" && b.kind === "pillar") return false;
    if (a.kind === "cover" && b.kind === "cover" && a.rotation === b.rotation) return false;
    return true;
  }
  const COMPAT = TILES.map((a) => DIRS.map((_, d) =>
    TILES.reduce((mask, b, i) => isCompatible(a, b, d) ? mask | (1 << i) : mask, 0)
  ));
  function adjacent(index, width, height) {
    const x = index % width, y = Math.floor(index / width);
    const result = [];
    for (let d = 0; d < 4; d++) {
      const nx = x + DIRS[d][0], ny = y + DIRS[d][1];
      if (nx >= 0 && nx < width && ny >= 0 && ny < height) result.push([ny * width + nx, d]);
    }
    return result;
  }
  function neighbors(result, index) {
    if (!result || !Array.isArray(result.tiles) || !Number.isInteger(index) || !result.tiles[index]) return [];
    const a = result.tiles[index];
    if (!a.walkable) return [];
    return adjacent(index, result.width, result.height).filter(([j, d]) => {
      const b = result.tiles[j];
      return b && b.walkable && surface(a, d) !== null && surface(a, d) === surface(b, OPP[d]);
    }).map(([j]) => j);
  }
  function findPath(result, start, end) {
    if (!Number.isInteger(start) || !Number.isInteger(end) ||
        !result || !Array.isArray(result.tiles) ||
        !result.tiles[start] || !result.tiles[end] || !result.tiles[start].walkable || !result.tiles[end].walkable) return [];
    const prev = new Int32Array(result.tiles.length).fill(-1);
    const queue = [start]; prev[start] = start;
    for (let p = 0; p < queue.length; p++) {
      const i = queue[p];
      if (i === end) {
        const path = [end];
        while (path[path.length - 1] !== start) path.push(prev[path[path.length - 1]]);
        return path.reverse();
      }
      for (const j of neighbors(result, i)) if (prev[j] < 0) { prev[j] = i; queue.push(j); }
    }
    return [];
  }
  function distances(result, start) {
    const dist = new Int32Array(result.tiles.length).fill(-1);
    if (!result.tiles[start] || !result.tiles[start].walkable) return dist;
    const queue = [start]; dist[start] = 0;
    for (let p = 0; p < queue.length; p++) {
      const i = queue[p];
      for (const j of neighbors(result, i)) if (dist[j] < 0) { dist[j] = dist[i] + 1; queue.push(j); }
    }
    return dist;
  }

  function spawnPlan(config) {
    const n = config.size, c = (n - 1) / 2, extent = c - 1;
    // Stabilize half-cell rounding when cardinal trig values contain tiny errors.
    const tangentClamp = value => Math.max(3, Math.min(n - 4, Math.round(value + 1e-9)));
    return Array.from({ length: config.players }, (_, p) => {
      const angle = (config.players === 2 ? Math.PI : -Math.PI / 2) + p * Math.PI * 2 / config.players;
      const dx = Math.cos(angle), dy = Math.sin(angle);
      const verticalEdge = Math.abs(dx) > Math.abs(dy);
      const radius = extent / Math.max(Math.abs(dx), Math.abs(dy));
      const x = verticalEdge ? (dx < 0 ? 1 : n - 2) : tangentClamp(c + dx * radius);
      const y = verticalEdge ? tangentClamp(c + dy * radius) : (dy < 0 ? 1 : n - 2);
      const tangent = verticalEdge ? [0, 1] : [1, 0];
      return {
        player: p + 1, x, y,
        units: TYPES.map((type, k) => {
          const offset = [0, -2, 2][k];
          return { type, x: x + tangent[0] * offset, y: y + tangent[1] * offset };
        })
      };
    });
  }

  function constraints(config, rng) {
    const n = config.size, count = n * n;
    const forced = new Map(), backbone = new Set(), spawns = spawnPlan(config);
    const center = Math.floor(n / 2) * n + Math.floor(n / 2);
    const index = (x, y) => y * n + x;
    function ground(i) { forced.set(i, GROUND); backbone.add(i); }
    ground(center);
    for (const spawn of spawns) {
      const inward = spawn.x === 1 ? [1, 0] : spawn.x === n - 2 ? [-1, 0] :
        spawn.y === 1 ? [0, 1] : [0, -1];
      const tangent = inward[0] ? [0, 1] : [1, 0];
      // Keep both the five-cell formation row and its inward escape lane clear,
      // including the empty cells between the three spaced starting units.
      for (let offset = -2; offset <= 2; offset++) {
        ground(index(spawn.x + tangent[0] * offset, spawn.y + tangent[1] * offset));
        ground(index(spawn.x + inward[0] + tangent[0] * offset,
          spawn.y + inward[1] + tangent[1] * offset));
      }
      // Protect a shortest route to contested central space before placing
      // elevation or bridge motifs. Motifs cannot lengthen that opening route.
      let x = spawn.x + inward[0], y = spawn.y + inward[1];
      const c = Math.floor(n / 2);
      while (x !== c || y !== c) {
        if (x !== c && (y === c || rng() < 0.5)) x += Math.sign(c - x);
        else y += Math.sign(c - y);
        ground(index(x, y));
      }
    }
    const candidates = shuffle(Array.from({ length: count }, (_, i) => i), rng);
    const elevations = Math.round(config.elevation * count / 90);
    let added = 0;
    for (const i of candidates) {
      if (added >= elevations) break;
      const x = i % n, y = Math.floor(i / n), horizontal = rng() < 0.5;
      const dx = horizontal ? 1 : 0, dy = horizontal ? 0 : 1;
      const cells = [-2, -1, 0, 1, 2].map(k => [x + dx * k, y + dy * k]);
      if (cells.some(([xx, yy], k) => {
        if (xx < 0 || xx >= n || yy < 0 || yy >= n) return true;
        const fixed = forced.get(index(xx, yy));
        return fixed !== undefined && (k !== 0 && k !== 4 || fixed !== GROUND);
      })) continue;
      const ids = cells.map(([xx, yy]) => index(xx, yy));
      ground(ids[0]); ground(ids[4]);
      forced.set(ids[1], BY_ID[horizontal ? "ramp_e" : "ramp_s"]);
      forced.set(ids[2], BY_ID.platform);
      forced.set(ids[3], BY_ID[horizontal ? "ramp_w" : "ramp_n"]);
      added++;
    }
    const bridgeGoal = config.obstacles > 0.05 ? Math.max(1, Math.round(config.obstacles * n / 9)) : 0;
    const bridges = [];
    for (const i of candidates) {
      if (bridges.length >= bridgeGoal) break;
      const x = i % n, y = Math.floor(i / n), horizontal = rng() < 0.5;
      const around = [[x, y], [x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
      if (around.some(([xx, yy]) => xx < 1 || xx >= n - 1 || yy < 1 || yy >= n - 1 || forced.has(index(xx, yy)))) continue;
      forced.set(i, BY_ID[horizontal ? "bridge_ew" : "bridge_ns"]);
      ground(index(x + (horizontal ? -1 : 0), y + (horizontal ? 0 : -1)));
      ground(index(x + (horizontal ? 1 : 0), y + (horizontal ? 0 : 1)));
      forced.set(index(x + (horizontal ? 0 : -1), y + (horizontal ? -1 : 0)), BY_ID.gap);
      forced.set(index(x + (horizontal ? 0 : 1), y + (horizontal ? 1 : 0)), BY_ID.gap);
      bridges.push(i);
    }
    // Build a connected ground backbone before collapse. Only the reserved
    // ramps/platforms/bridge/gap motifs are forbidden to this path planner.
    const connected = new Set([center]);
    function connect(target, leaveTargetFree) {
      const prev = new Int32Array(count).fill(-1), queue = [target];
      prev[target] = target;
      let found = -1;
      for (let p = 0; p < queue.length; p++) {
        const i = queue[p];
        if (connected.has(i)) { found = i; break; }
        for (const [j] of shuffle(adjacent(i, n, n), rng)) {
          if (prev[j] >= 0 || (forced.has(j) && forced.get(j) !== GROUND)) continue;
          prev[j] = i; queue.push(j);
        }
      }
      if (found < 0) throw new Error("Reserved terrain left no route to a spawn or platform.");
      const path = [found];
      while (path[path.length - 1] !== target) path.push(prev[path[path.length - 1]]);
      for (const i of path) if (!leaveTargetFree || i !== target) { ground(i); connected.add(i); }
    }
    for (const i of Array.from(backbone)) if (!connected.has(i)) connect(i, false);
    // A connected dominating ground set ensures each remaining ground choice
    // touches a proven route. WFC can now select obstacles without stranding it.
    for (const i of shuffle(Array.from({ length: count }, (_, j) => j), rng)) {
      if (forced.has(i) || adjacent(i, n, n).some(([j]) => connected.has(j))) continue;
      connect(i, true);
    }
    return { forced, spawns, bridges, backbone: connected.size };
  }

  function weightTable(config) {
    const o = config.obstacles;
    return TILES.map(t => {
      if (t.kind === "ground") return 1 + 8 * (1 - o);
      if (t.kind === "cover") return o * 3.3;
      if (t.kind === "pillar") return o * 2.2;
      if (t.kind === "gap") return o * 2.6;
      return t.weight;
    });
  }
  function entropy(mask, weights) {
    let total = 0, weightedLog = 0;
    for (let i = 0; i < TILES.length; i++) if (mask & (1 << i)) {
      const w = weights[i]; total += w; weightedLog += w * Math.log(w);
    }
    return Math.log(total) - weightedLog / total;
  }
  function solve(config, plan, rng) {
    const n = config.size, count = n * n, weights = weightTable(config);
    let available = 1 << GROUND;
    for (let i = 1; i <= BY_ID.gap; i++) if (weights[i] > 0) available |= 1 << i;
    const domains = new Uint32Array(count).fill(available);
    for (const [i, t] of plan.forced) domains[i] = 1 << t;
    let propagations = 0;
    function propagate(queue) {
      for (let p = 0; p < queue.length; p++) {
        const i = queue[p], domain = domains[i];
        if (!domain) return false;
        for (const [j, d] of adjacent(i, n, n)) {
          let allowed = 0;
          for (let t = 0; t < TILES.length; t++) if (domain & (1 << t)) allowed |= COMPAT[t][d];
          const narrowed = domains[j] & allowed;
          if (narrowed !== domains[j]) {
            domains[j] = narrowed; propagations++; queue.push(j);
            if (!narrowed) return false;
          }
        }
      }
      return true;
    }
    if (!propagate(Array.from({ length: count }, (_, i) => i))) return null;
    const trace = [];
    while (true) {
      let best = -1, bestScore = Infinity, bestEntropy = 0;
      for (let i = 0; i < count; i++) {
        const domain = domains[i];
        if ((domain & (domain - 1)) === 0) continue;
        const value = entropy(domain, weights), score = value + rng() * 1e-7;
        if (score < bestScore) { best = i; bestScore = score; bestEntropy = value; }
      }
      if (best < 0) break;
      let total = 0;
      for (let t = 0; t < TILES.length; t++) if (domains[best] & (1 << t)) total += weights[t];
      let pick = rng() * total, selected = -1;
      for (let t = 0; t < TILES.length; t++) if (domains[best] & (1 << t)) {
        pick -= weights[t];
        if (pick <= 0) { selected = t; break; }
      }
      if (selected < 0) return null;
      domains[best] = 1 << selected;
      trace.push({ index: best, tileId: TILES[selected].id, entropy: bestEntropy });
      if (!propagate([best])) return null;
    }
    return {
      tiles: Array.from(domains, (mask, index) => {
        const t = TILES[31 - Math.clz32(mask)];
        return Object.assign({}, t, { edges: t.edges.slice(), x: index % n, y: Math.floor(index / n) });
      }),
      trace, propagations
    };
  }

  function populateFeatures(result, plan, rng) {
    if (!result.config.features) return [];
    const n = result.width, occupied = new Set();
    for (const s of result.spawns) for (const u of s.units) occupied.add(u.y * n + u.x);
    const reachable = distances(result, result.spawns[0].y * n + result.spawns[0].x);
    const candidates = shuffle(result.tiles.map((_, i) => i).filter(i =>
      reachable[i] >= 0 && result.tiles[i].kind === "ground" && !occupied.has(i) &&
      result.spawns.every(s => Math.abs(s.x - i % n) + Math.abs(s.y - Math.floor(i / n)) > 2)
    ), rng);
    // Start in contested space, then spread markers so outlines remain readable.
    const c = (n - 1) / 2;
    candidates.sort((a, b) =>
      Math.max(Math.abs(a % n - c), Math.abs(Math.floor(a / n) - c)) -
      Math.max(Math.abs(b % n - c), Math.abs(Math.floor(b / n) - c)));
    const resultFeatures = [];
    function take(type, link) {
      if (resultFeatures.length) {
        const score = i => {
          const x = i % n, y = Math.floor(i / n);
          const separation = Math.min(...resultFeatures.map(f => Math.abs(f.x - x) + Math.abs(f.y - y)));
          const radius = Math.abs(x - c) + Math.abs(y - c);
          return separation * 2 - radius * 0.35;
        };
        candidates.sort((a, b) => score(b) - score(a));
      }
      const i = candidates.shift();
      if (i === undefined) return null;
      occupied.add(i);
      const item = { type, x: i % n, y: Math.floor(i / n) };
      if (link) item.link = { x: link % n, y: Math.floor(link / n) };
      resultFeatures.push(item); return item;
    }
    for (let i = 0; i < result.config.players * 2; i++) take(FEATURE_TYPES[i % 4]);
    if (plan.bridges.length) take("switch", plan.bridges[0]);
    const a = take("jump"), b = take("jump");
    if (a && b) { a.link = { x: b.x, y: b.y }; b.link = { x: a.x, y: a.y }; }
    return resultFeatures;
  }
  function statsFor(result, solved, plan, attempt) {
    const n = result.width, starts = result.spawns.map(s => s.y * n + s.x);
    const allDistances = starts.map(i => distances(result, i));
    const spawnDistances = [];
    for (let a = 0; a < starts.length; a++) for (let b = a + 1; b < starts.length; b++) {
      spawnDistances.push({ from: a + 1, to: b + 1, distance: allDistances[a][starts[b]] });
    }
    const walkable = result.tiles.filter(t => t.walkable).length;
    const reachable = Array.from(allDistances[0]).filter(d => d >= 0).length;
    const center = Math.floor(n / 2) * n + Math.floor(n / 2);
    const centerDistances = allDistances.map(d => d[center]);
    const averageOpponent = allDistances.map((dist, i) =>
      starts.reduce((sum, s, j) => sum + (i === j ? 0 : dist[s]), 0) / (starts.length - 1));
    const spread = values => (Math.max(...values) - Math.min(...values)) / Math.max(1, ...values);
    const balance = Math.max(0, Math.min(100, Math.round(100 - spread(centerDistances) * 60 - spread(averageOpponent) * 40)));
    return {
      collapses: solved.trace.length, propagations: solved.propagations,
      restarts: attempt - 1, attempts: attempt, walkable, reachable,
      connectivity: walkable ? reachable / walkable : 0, balance, spawnDistances,
      centerDistances, fixedCells: plan.forced.size, backboneCells: plan.backbone,
      obstacleCells: result.tiles.length - walkable
    };
  }
  function validate(result) {
    const errors = [], warnings = [];
    const fail = message => { if (!errors.includes(message)) errors.push(message); };
    if (!result || typeof result !== "object") return { ok: false, errors: ["Missing arena result."], warnings };
    const w = result.width, h = result.height;
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 ||
        !Array.isArray(result.tiles) || result.tiles.length !== w * h) {
      return { ok: false, errors: ["Tile count must match positive integer arena dimensions."], warnings };
    }
    for (let i = 0; i < result.tiles.length; i++) {
      const t = result.tiles[i];
      if (!t || !Object.prototype.hasOwnProperty.call(BY_ID, t.id)) { fail("Unknown or missing tile descriptor."); continue; }
      for (const [j, d] of adjacent(i, w, h)) if (result.tiles[j] && !isCompatible(t, result.tiles[j], d)) {
        fail("Incompatible neighboring tiles at " + i + " and " + j + ".");
      }
      const x = i % w, y = Math.floor(i / w);
      for (let d = 0; d < 4; d++) {
        if ((x + DIRS[d][0] < 0 || x + DIRS[d][0] >= w || y + DIRS[d][1] < 0 || y + DIRS[d][1] >= h) && mandatoryEdge(t, d)) {
          fail("A ramp or bridge endpoint exits the arena.");
        }
      }
    }
    if (errors.length) return { ok: false, errors, warnings };
    const validPoint = p => p && Number.isInteger(p.x) && Number.isInteger(p.y) && p.x >= 0 && p.y >= 0 && p.x < w && p.y < h;
    const spawns = result.spawns;
    if (!Array.isArray(spawns) || ![2, 3, 4].includes(spawns.length)) {
      return { ok: false, errors: ["Arena must contain two to four player spawns."], warnings };
    }
    if (result.config && spawns.length !== result.config.players) fail("Player count does not match spawn count.");
    const occupied = new Set();
    let start = -1;
    for (let p = 0; p < spawns.length; p++) {
      const s = spawns[p];
      if (!validPoint(s) || s.player !== p + 1) { fail("Invalid player spawn."); continue; }
      const si = s.y * w + s.x;
      if (!result.tiles[si].walkable) fail("Spawn is not walkable.");
      if (start < 0) start = si;
      if (!Array.isArray(s.units) || s.units.length !== 3 || TYPES.some(type => s.units.filter(u => u && u.type === type).length !== 1)) {
        fail("Each player needs one pikeman, one rifleman, and one bombardier."); continue;
      }
      for (const u of s.units) {
        if (!validPoint(u)) { fail("Invalid unit location."); continue; }
        const ui = u.y * w + u.x;
        if (occupied.has(ui)) fail("Units overlap.");
        occupied.add(ui);
        if (!result.tiles[ui].walkable) fail("Unit is not on walkable terrain.");
      }
    }
    const dist = start >= 0 ? distances(result, start) : new Int32Array(w * h).fill(-1);
    for (let i = 0; i < result.tiles.length; i++) if (result.tiles[i].walkable && dist[i] < 0) fail("Walkable terrain is disconnected.");
    if (!Array.isArray(result.features)) fail("Features must be an array.");
    else for (const f of result.features) {
      if (!validPoint(f) || !FEATURE_TYPES.includes(f.type)) { fail("Invalid feature marker."); continue; }
      const fi = f.y * w + f.x;
      if (dist[fi] < 0) fail("A feature is unreachable.");
      if (occupied.has(fi)) fail("Feature or unit markers overlap.");
      occupied.add(fi);
      if (f.link && (!validPoint(f.link) || dist[f.link.y * w + f.link.x] < 0)) fail("Feature link is unreachable.");
      if ((f.type === "jump" || f.type === "switch") && !f.link) fail("Interactive marker requires a link.");
    }
    if (result.stats && result.stats.balance < 70) warnings.push("Starting route lengths differ substantially; compare spawn distances before gameplay.");
    warnings.push("Balance measures route access only; weapon range, damage, and turn order are not simulated.");
    return { ok: errors.length === 0, errors, warnings };
  }
  function generate(options) {
    const config = normalize(options);
    let reason = "No solution";
    for (let attempt = 1; attempt <= 12; attempt++) {
      const rng = random(JSON.stringify({
        players: config.players, size: config.size, seed: config.seed,
        obstacles: config.obstacles, elevation: config.elevation
      }) + ":" + attempt);
      try {
        const plan = constraints(config, rng), solved = solve(config, plan, rng);
        if (!solved) { reason = "Tile adjacency contradiction"; continue; }
        const result = {
          version: 1, seed: config.seed, config, width: config.size, height: config.size,
          tiles: solved.tiles, spawns: plan.spawns, features: [], stats: null,
          trace: solved.trace, validation: null
        };
        result.features = populateFeatures(result, plan, rng);
        result.stats = statsFor(result, solved, plan, attempt);
        result.validation = validate(result);
        if (result.validation.ok) return result;
        reason = result.validation.errors.join("; ");
      } catch (error) {
        reason = error.message;
      }
    }
    throw new Error("No valid arena after 12 bounded WFC attempts: " + reason);
  }
  return Object.freeze({ TILES, DEFAULTS, generate, validate, neighbors, findPath, isCompatible });
});
