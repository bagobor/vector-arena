/* AI battle presentation: cached wireframe terrain + bounded geometric effects.
   The host owns time; setBattle(snapshot, transition, progress) never starts a loop. */
(function (global) {
  'use strict';
  const TEAM_COLORS = ['#42f5ed', '#ff667b', '#b4f866', '#c69aff'];
  const clamp = (value, min = 0, max = 1) => Math.max(min, Math.min(max, value));
  const mix = (a, b, t) => a + (b - a) * t;
  const ease = t => 1 - Math.pow(1 - clamp(t), 3);
  const TAU = Math.PI * 2;
  const MAX_EFFECT_SEGMENTS = 40;

  class BattleRenderer extends global.ArenaRenderer {
    constructor(canvas, callbacks = {}) {
      super(canvas, callbacks);
      this.options.effects = true;
      this.battle = null;
      this.transition = null;
      this.battleProgress = 1;
      this.terrainCache = null;
      this.cachedKey = null;
      this.cachedArena = null;
      this.effectSegments = 0;
    }

    setBattle(snapshot, transition = null, progress = 1) {
      this.battle = snapshot;
      this.transition = transition;
      this.battleProgress = Number.isFinite(progress) ? clamp(progress) : 1;
      this.progress = null;
      if (!snapshot) this.level = null;
      else this.level = this._visibleSnapshot().arena;
      this._requestDraw();
    }

    getDisplayedUnits() {
      if (!this.battle) return [];
      return this._animatedUnits(this._visibleSnapshot())
        .filter(unit => (unit.opacity ?? 1) >= 0.015)
        .sort((a, b) => this._depth(a.x, a.y) - this._depth(b.x, b.y))
        .map(unit => ({ ...unit }));
    }

    getUnitAtCell(index) {
      if (!this.battle || !Number.isInteger(index)) return null;
      const units = this.getDisplayedUnits();
      const width = this._visibleSnapshot().arena.width;
      for (let i = units.length - 1; i >= 0; i--) {
        const unit = units[i];
        if (Math.round(unit.y) * width + Math.round(unit.x) === index) return unit;
      }
      return null;
    }

    destroy() {
      super.destroy();
      this.terrainCache = null;
      this.cachedArena = null;
      this.battle = null;
      this.transition = null;
    }

    _visibleSnapshot() {
      if (this.transition && this.battleProgress >= 0.72) return this.transition.after || this.battle;
      if (this.transition && this.battleProgress >= 0.14) return this.transition.prepared || this.transition.before || this.battle;
      return this.transition?.before || this.battle;
    }

    _draw() {
      if (!this.battle) { super._draw(); return; }
      if (this.destroyed) return;
      const visible = this._visibleSnapshot();
      this.level = visible.arena;
      this._drawTerrain(visible);
      this.effectSegments = 0;
      this.metrics.effectSegments = 0;
      this._drawRelay(visible.relay);
      const features = (visible.features || []).filter(feature => feature.active !== false);
      if (this.options.features) features.forEach(feature => {
        const tile = this._tile(feature.y * this.level.width + feature.x);
        if (tile) this._drawFeature(feature, tile);
      });
      const units = this._animatedUnits(visible);
      if (this.options.units) {
        units.sort((a, b) => this._depth(a.x, a.y) - this._depth(b.x, b.y));
        units.forEach(unit => this._drawBattleUnit(unit));
      }
      if (this.path?.length) this._drawPath();
      if (this.hovered != null && this.hovered !== this.selected) this._drawHighlight(this.hovered, '#7793a6', 1);
      if (this.selected != null) this._drawHighlight(this.selected, '#e8f8ff', 1.8);
      if (this.options.effects && this.transition) this._drawEffects(units);
      this.metrics.effectSegments = this.effectSegments;
    }

    _drawTerrain(snapshot) {
      const key = [this.width, this.height, this.dpr, this.angle, this.zoom, this.pan.x, this.pan.y,
        this.options.view, this.options.grid, this.options.connections, this.options.spawnZones,
        this.options.heatmap, snapshot.turn].join('|');
      if (!this.terrainCache || this.cachedKey !== key || this.cachedArena !== this.level) {
        if (!this.terrainCache) this.terrainCache = document.createElement('canvas');
        this.terrainCache.width = this.canvas.width;
        this.terrainCache.height = this.canvas.height;
        const saved = { ctx: this.ctx, options: this.options, selected: this.selected, hovered: this.hovered, path: this.path };
        this.ctx = this.terrainCache.getContext('2d');
        this.options = { ...saved.options, units: false, features: false };
        this.selected = null;
        this.hovered = null;
        this.path = [];
        this.traceOrder = this.traceOrder || new Map();
        this.traceEntropy = this.traceEntropy || new Map();
        try {
          super._draw();
          this.cachedMetrics = { ...this.metrics };
          this.cachedHits = this.hitShapes.slice();
          this.cachedKey = key;
          this.cachedArena = this.level;
        } finally {
          this.ctx = saved.ctx;
          this.options = saved.options;
          this.selected = saved.selected;
          this.hovered = saved.hovered;
          this.path = saved.path;
        }
      }
      this.metrics = { ...this.cachedMetrics };
      this.hitShapes = this.cachedHits.slice();
      const ctx = this.ctx;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, this.width, this.height);
      ctx.drawImage(this.terrainCache, 0, 0, this.width, this.height);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
    }

    _drawRelay(relay) {
      if (!relay) return;
      const owned = relay.controller != null;
      const color = relay.contested ? '#ff865e' : owned ? TEAM_COLORS[this._playerIndex(relay.controller)] : '#ffc253';
      const radius = Math.max(0, Math.floor(relay.radius ?? 1));
      for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
        if ((!dx && !dy) || Math.abs(dx) + Math.abs(dy) > radius) continue;
        const x = relay.x + dx, y = relay.y + dy;
        if (x < 0 || y < 0 || x >= this.level.width || y >= this.level.height) continue;
        const surface = this._surface(y * this.level.width + x, 0.12).map(([u, v, z]) => [u, v, z + 0.025]);
        this._line3(surface, color + '88', 1.1, true, relay.contested ? [3, 3] : []);
        const outer = dx > 0 ? 1 : dx < 0 ? 3 : dy > 0 ? 2 : 0;
        this._line3([surface[outer], surface[(outer + 1) % 4]], color, 1.6, false, [], 4);
      }
      const x = relay.x + 0.5, y = relay.y + 0.5, z = this._unitHeight(relay) + 0.05;
      const ring = (r, h) => Array.from({ length: 12 }, (_, i) => [x + Math.cos(i * TAU / 12) * r, y + Math.sin(i * TAU / 12) * r, z + h]);
      this._line3(ring(.5, 0), color + '53', 2.6, true, [], 5);
      this._line3(ring(.45, .02), color, 1.7, true, [], 5);
      this._line3(ring(.29, .12), color + 'aa', 1, true);
      const [cx, cy] = this._project(x, y, z), size = clamp(this.scale * .27, 5, 16);
      const lift = this.zScale ? size * 2 : 0;
      const at = (u, v) => [cx + u * size, cy - lift + v * size];
      const gem = [at(0, -1.25), at(.86, 0), at(0, 1.25), at(-.86, 0)];
      if (lift) this._stroke([at(0, 1.25), at(0, 1.8)], color, 1.6);
      this._stroke(gem, '#060b17', 4, true);
      this._stroke(gem, color, 1.7, true, [], 5);
      this._stroke([gem[0], at(-.22, 0), gem[2]], '#fff4c9', 1.3, false, [], 4);
      this._stroke([gem[1], at(-.22, 0), gem[3]], color, 1);
      const label = at(0, -1.25);
      label[1] -= 10;
      if (relay.contested || owned) this._label(relay.contested ? 'CONTESTED' : `P${relay.controller}`, label, color, 11);
      if (relay.contested) (relay.occupants || []).slice(0, 4).forEach((player, index, players) => {
        const left = label[0] + (index - (players.length - 1) / 2) * 10;
        this._stroke([[left - 3, label[1] + 8], [left + 3, label[1] + 8]], TEAM_COLORS[this._playerIndex(player)], 1.6);
      });
    }

    _drawTile(index, tile, x, y) {
      if (tile.kind !== 'bridge' || !tile.closed) { super._drawTile(index, tile, x, y); return; }
      const rotated = (tile.rotation || 0) % 180 === 90;
      const point = (u, v, z = 0) => rotated ? [x + v, y + u, z] : [x + u, y + v, z];
      [0, 1].forEach(end => {
        const inside = end ? 0.8 : 0.2;
        this._line3([point(0.2, end), point(0.2, inside), point(0.8, inside), point(0.8, end)], '#725e4a', 1.1);
        this._line3([point(0.2, end, 0.13), point(0.8, end, 0.13)], '#d2a068', 1.1);
      });
      this._line3([point(0.4, 0.4), point(0.6, 0.6)], '#856b50', 1);
      this._line3([point(0.6, 0.4), point(0.4, 0.6)], '#856b50', 1);
      this.hitShapes.push({ index, polygon: this._surface(index).map(p => this._project(...p)) });
    }

    _playerIndex(player) {
      const index = (this.battle.players || []).findIndex(candidate => candidate.id === player);
      return index >= 0 ? index % 4 : clamp(Number(player) - 1, 0, 3);
    }

    _unitHeight(unit, arena = this.level) {
      const x = clamp(Math.floor(unit.x), 0, arena.width - 1);
      const y = clamp(Math.floor(unit.y), 0, arena.height - 1);
      const tile = arena.tiles[y * arena.width + x];
      return tile ? this._surfaceHeight(tile) : 0;
    }

    _pathPosition(path, t) {
      if (!path?.length) return null;
      if (path.length === 1) return { ...path[0], z: path[0].z ?? 0, gait: 0, moving: false, heading: 0 };
      const distances = path.slice(1).map((step, index) => Math.max(0.01, Math.hypot(step.x - path[index].x, step.y - path[index].y)));
      const length = distances.reduce((sum, distance) => sum + distance, 0);
      let remaining = clamp(t) * length, segment = 0;
      while (segment < distances.length - 1 && remaining > distances[segment]) remaining -= distances[segment++];
      const local = clamp(remaining / distances[segment]);
      const a = path[segment], b = path[segment + 1];
      const jumping = Boolean(b.jump);
      return {
        x: mix(a.x, b.x, local), y: mix(a.y, b.y, local),
        z: mix(a.z ?? this._unitHeight(a), b.z ?? this._unitHeight(b), local) + (jumping ? Math.sin(local * Math.PI) * 0.85 : 0),
        gait: t * length * TAU, moving: t > 0 && t < 1, jumping,
        jumpRole: b.jumpRole || null, stagingPair: b.stagingPair,
        heading: Math.atan2(b.y - a.y, b.x - a.x)
      };
    }

    _animatedUnits(snapshot) {
      const transition = this.transition, progress = this.battleProgress;
      const units = (snapshot.units || []).filter(unit => unit.alive !== false && unit.hp > 0).map(unit => ({
        ...unit, z: this._unitHeight(unit), gait: 0, opacity: 1, moving: false,
        heading: Math.atan2((this.level.height - 1) / 2 - unit.y, (this.level.width - 1) / 2 - unit.x),
        active: transition ? unit.id === transition.actorId : unit.player === snapshot.activePlayer
      }));
      if (!transition) return units;
      const before = transition.prepared || transition.before || this.battle;
      const motion = this._pathPosition(transition.path, clamp((progress - 0.14) / 0.31));
      const actor = units.find(unit => unit.id === transition.actorId);
      if (actor && motion && transition.path.length > 1 && progress < 0.72) Object.assign(actor, motion);
      const aim = transition.melee?.to || transition.shot?.intendedTo || transition.shot?.to;
      if (actor && aim && (progress < 0.14 || progress >= 0.45)) {
        actor.heading = Math.atan2(aim.y - actor.y, aim.x - actor.x);
      }
      if (progress >= 0.72) {
        const knockback = ease((progress - 0.72) / 0.2);
        (transition.hits || []).forEach(hit => {
          let unit = units.find(candidate => candidate.id === hit.unitId);
          if (!unit && hit.killed) {
            const original = (before.units || []).find(candidate => candidate.id === hit.unitId);
            if (original) { unit = { ...original, active: false, gait: 0, heading: 0, moving: false }; units.push(unit); }
          }
          if (!unit) return;
          const from = hit.from || unit, to = hit.to || from;
          unit.x = mix(from.x, to.x, knockback);
          unit.y = mix(from.y, to.y, knockback);
          unit.z = mix(this._unitHeight(from, before.arena), this._unitHeight(to), knockback);
          if (from.x !== to.x || from.y !== to.y) unit.z += Math.sin(knockback * Math.PI) * 0.3;
          unit.opacity = hit.killed ? 1 - ease((progress - 0.72) / 0.25) : 1;
          unit.dissolving = hit.killed;
          unit.recoil = (1 - knockback) * Math.sin(knockback * Math.PI * 3) * 0.1;
        });
      }
      return units;
    }

    _pikeThrust(unit) {
      if (!this.transition?.melee || this.transition.actorId !== unit.id) return 0;
      const progress = this.battleProgress;
      if (progress < 0.45 || progress > 0.84) return 0;
      if (progress >= 0.72) return 1 - ease((progress - 0.72) / 0.12);
      return ease(((progress - 0.45) / 0.27 - 0.6) / 0.4);
    }

    _weaponRecoil(unit) {
      if (this.transition?.actorId !== unit.id || !this.transition.shot) return 0;
      const rifle = this.transition.shot.kind === 'rifle', start = rifle ? 0.63 : 0.45, duration = rifle ? 0.13 : 0.1;
      if (this.battleProgress <= start || this.battleProgress >= start + duration) return 0;
      return Math.sin((this.battleProgress - start) / duration * Math.PI) * 0.06;
    }

    _drawBattleUnit(unit) {
      if (unit.opacity < 0.015) return;
      const color = TEAM_COLORS[this._playerIndex(unit.player)];
      const x = unit.x + 0.5, y = unit.y + 0.5, z = (unit.z || 0) + 0.035;
      const heading = unit.heading || 0, cos = Math.cos(heading), sin = Math.sin(heading);
      const point = (u, v, height) => [x + u * cos - v * sin + (unit.recoil || 0), y + u * sin + v * cos, z + height];
      const model = this.getMachineModel(unit);
      const thrust = this._pikeThrust(unit), target = this.transition?.melee?.to;
      const ramExtension = target && thrust ? (Math.hypot(target.x - unit.x, target.y - unit.y) - model.weapon.muzzle[0]) * thrust : 0;
      const ramLift = target && thrust ? ((target.z ?? z + model.weapon.muzzle[2]) - z - model.weapon.muzzle[2]) * thrust : 0;
      const weaponRecoil = this._weaponRecoil(unit);
      const ctx = this.ctx;
      ctx.save();
      ctx.globalAlpha = unit.opacity ?? 1;
      const hitCorners = [], bounds = model.bodyBounds;
      [bounds.min[0], bounds.max[0]].forEach(u => [bounds.min[1], bounds.max[1]].forEach(v => [0, bounds.max[2]].forEach(height => hitCorners.push(this._project(...point(u, v, height))))));
      const cell = Math.round(unit.y) * this.level.width + Math.round(unit.x), hull = this._convexHull(hitCorners);
      if (unit.active || cell === this.selected) {
        const accent = cell === this.selected ? '#effbff' : color;
        for (const [u, v] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
          this._line3([[x + u * .28, y + v * .54, z], [x + u * .54, y + v * .54, z],
            [x + u * .54, y + v * .28, z]], accent, 1.7, false, [], 5);
        }
      }
      this._drawMachineGeometry(unit, point, color, {
        drivePhase: unit.moving ? unit.gait || 0 : 0,
        ramExtension, ramLift, recoil: weaponRecoil
      });
      const label = this._project(x, y, z + model.height);
      label[1] -= (this.zScale ? .36 : .55) * this.scale * this.yScale + 6;
      const half = clamp(this.scale * .29, 6, 15), font = clamp(this.scale * .32, 9, 12);
      const role = unit.type === 'pikeman' ? 'P' : unit.type === 'bombardier' ? 'B' : 'R';
      this._label(role, [label[0] - half - 6, label[1]], color, font);
      const hp = clamp(unit.hp / Math.max(1, unit.maxHp));
      const bar = fraction => [label[0] + (2 * fraction - 1) * half, label[1]];
      this._stroke([bar(0), bar(1)], '#050b19', 4.5);
      if (hp < 1) this._stroke([bar(hp), bar(1)], '#42506a', 2.4);
      if (hp) this._stroke([bar(0), bar(hp)], hp <= .25 ? '#ffa352' : color, 2.3);
      if (half > 8) for (let i = 1; i < 4; i++) {
        const [px, py] = bar(i / 4);
        this._stroke([[px, py - 1.4], [px, py + 1.4]], '#050b19', .9);
      }
      if (unit.active && this.transition) {
        const [px, py] = label;
        this._stroke([[px - 5, py - 10], [px, py - 6], [px + 5, py - 10]], '#f2feff', 2.25);
      }
      if (unit.shield) {
        const shield = [[-0.38, -0.18], [-0.33, 0.43], [0, 0.75], [0.33, 0.43], [0.38, -0.18]];
        const center = this._project(x, y, z + 0.25), radius = Math.max(10, this.scale * 0.58);
        this._stroke(shield.map(([u, v]) => [center[0] + u * radius, center[1] + v * radius]), '#b8dcf4', 0.9);
      }
      if (unit.overcharge) {
        const [px, py] = bar(1);
        this._stroke([[px + 7, py - 5], [px + 4, py], [px + 8, py], [px + 5, py + 5]], '#ffd368', 1.6);
      }
      ctx.restore();
      this.hitShapes.push({ index: cell, polygon: hull });
    }

    _effectStroke(points, color, width = 1, closed = false, dash = []) {
      const segments = points.length - 1 + Number(closed);
      if (segments < 1 || this.effectSegments + segments > MAX_EFFECT_SEGMENTS) return false;
      this._stroke(points, color, width, closed, dash, !dash.length && width >= 1.5 ? 5 : 0);
      this.effectSegments += segments;
      return true;
    }
    _effectLine(points, color, width = 1, closed = false, dash = []) {
      return this._effectStroke(points.map(point => this._project(...point)), color, width, closed, dash);
    }
    _shotPoint(shot, t) {
      return [mix(shot.from.x, shot.to.x, t) + 0.5, mix(shot.from.y, shot.to.y, t) + 0.5,
        mix(shot.from.z || 0, shot.to.z || 0, t) + 4 * (shot.arcHeight || 0) * t * (1 - t)];
    }
    _ring(x, y, z, radius, color, sides = 10, width = 1) {
      const points = Array.from({ length: sides }, (_, i) => [x + Math.cos(i / sides * TAU) * radius, y + Math.sin(i / sides * TAU) * radius, z]);
      this._effectLine(points, color, width, true);
    }

    _drawEffects(units) {
      const transition = this.transition, progress = this.battleProgress;
      const actor = units.find(unit => unit.id === transition.actorId);
      const color = TEAM_COLORS[this._playerIndex(transition.player ?? actor?.player ?? 1)];
      const ctx = this.ctx;
      ctx.save();
      if (progress < 0.45) {
        if (transition.skill && progress < 0.14) this._drawSkill(units, progress / 0.14);
        else {
          const staging = this._stagingInteraction(actor);
          if (progress >= 0.14 && actor?.moving && actor.jumping && staging) {
            this._drawStagingPulse(staging, (progress - 0.14) / 0.31);
          }
          this._drawIntent(actor, color);
        }
      } else if (progress < 0.72) {
        if (transition.shot) this._drawProjectile(transition.shot, (progress - 0.45) / 0.27, color, actor);
        else if (transition.melee && actor) this._drawMeleeTrail(actor, transition.melee, (progress - 0.45) / 0.27, color);
        else if (transition.interaction && actor) this._drawUse(actor, transition.interaction, (progress - 0.45) / 0.27, color);
      } else {
        this._drawImpact((progress - 0.72) / 0.28, color);
      }
      ctx.restore();
    }

    _drawCardSymbol(type, point, radius, color) {
      const xy = (u, v) => [point[0] + u * radius, point[1] + v * radius];
      if (type === 'repair') {
        this._effectStroke([xy(-0.7, 0), xy(0.7, 0)], color, 1.5);
        this._effectStroke([xy(0, -0.7), xy(0, 0.7)], color, 1.5);
      } else if (type === 'empower' || type === 'overcharge') {
        this._effectStroke([xy(0.6, -0.9), xy(-0.5, 0.05), xy(0.4, 0.05), xy(-0.5, 0.9)], color, 1.4);
      } else {
        this._effectStroke([xy(-0.7, -0.7), xy(0.7, -0.7), xy(0.65, 0.2), xy(0, 0.9), xy(-0.65, 0.2)], color, 1.3, true);
      }
    }

    _drawSkill(units, time) {
      const skill = this.transition.skill, target = units.find(unit => unit.id === skill.targetId);
      if (!target) return;
      const type = skill.type === 'overcharge' ? 'empower' : skill.type;
      const color = type === 'repair' ? '#b5eb78' : type === 'empower' ? '#f4cf85' : '#b8dcf4';
      const x = target.x + 0.5, y = target.y + 0.5, z = target.z;
      const phase = ease(time), point = this._project(x, y, z + 1 + phase * 0.15);
      this.ctx.globalAlpha = 0.85 - time * 0.25;
      this._ring(x, y, z + 0.04, 0.22 + phase * 0.55, color, 8, 1.4);
      const r = 7;
      this._effectStroke([[point[0] - r, point[1] - r * 1.35], [point[0] + r * 0.5, point[1] - r * 1.35], [point[0] + r, point[1] - r * 0.85], [point[0] + r, point[1] + r * 1.35], [point[0] - r, point[1] + r * 1.35]], color, 1.2, true);
      this._drawCardSymbol(type, point, r * 0.8, color);
      const gain = Math.max(0, (skill.afterHp ?? target.hp) - (skill.beforeHp ?? target.hp));
      this._label(type === 'repair' ? `REPAIR +${gain}` : type.toUpperCase(), [point[0], point[1] - 19], color, 9);
    }

    _drawIntent(actor, color) {
      const transition = this.transition, progress = this.battleProgress;
      const path = transition.path || [];
      this.ctx.globalAlpha = progress < 0.14 ? 0.65 : 0.35;
      const maxPath = path.slice(0, 14).map(step => [step.x + 0.5, step.y + 0.5, (step.z ?? this._unitHeight(step)) + 0.03]);
      if (maxPath.length > 1) this._effectLine(maxPath, color, 1.8, false, [5, 4]);
      if (transition.shot && actor) {
        const original = transition.shot, bombard = original.kind === 'bombard';
        const shot = { ...original, from: { x: actor.x, y: actor.y, z: actor.z + (bombard ? 0.8 : 0.45) },
          to: bombard ? original.intendedTo || original.to : original.to,
          arcHeight: bombard ? original.intendedArcHeight ?? global.BattleEngine?.CLASSES?.bombardier?.arcHeight ?? 3.2 : 0 };
        const steps = bombard ? 8 : 1;
        const arc = Array.from({ length: steps + 1 }, (_, i) => this._shotPoint(shot, i / steps));
        this.ctx.globalAlpha = 0.65;
        this._effectLine(arc, color, 1.4, false, [4, 5]);
        this.ctx.globalAlpha = 0.8;
        if (bombard && original.scatterRadius > 0) {
          this._ring(shot.to.x + 0.5, shot.to.y + 0.5, (shot.to.z || 0) + 0.025, original.scatterRadius, color, 10, 1.1);
          const center = this._project(shot.to.x + 0.5, shot.to.y + 0.5, (shot.to.z || 0) + 0.025);
          this._effectStroke([[center[0] - 2, center[1]], [center[0] + 2, center[1]]], color, 1);
          this._effectStroke([[center[0], center[1] - 2], [center[0], center[1] + 2]], color, 1);
        } else this._drawTarget(shot.to, color);
      }
      if (transition.melee) {
        this.ctx.globalAlpha = 0.7;
        this._drawTarget(transition.melee.to, color);
      }
      if (actor?.moving && actor.jumping && transition.interaction?.role !== 'staging' && actor.jumpRole !== 'staging') {
        this.ctx.globalAlpha = 0.4;
        this._ring(actor.x + 0.5, actor.y + 0.5, this._unitHeight(actor) + 0.02, 0.25, color, 6, 0.9);
      }
    }

    _drawTarget(point, color) {
      const target = this._project(point.x + 0.5, point.y + 0.5, (point.z || 0) + 0.02), r = 5;
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([dx, dy]) => this._effectStroke([[target[0] + dx * r, target[1] + dy * 2], [target[0] + dx * r, target[1] + dy * r], [target[0] + dx * 2, target[1] + dy * r]], color, 1));
    }

    _drawMeleeTrail(actor, melee, time, color) {
      if (time < 0.62) return;
      const dx = melee.to.x - actor.x, dy = melee.to.y - actor.y, distance = Math.max(0.01, Math.hypot(dx, dy));
      const reach = mix(0.9, distance, this._pikeThrust(actor));
      this.ctx.globalAlpha = 0.4;
      [-1, 1].forEach(side => {
        const x = actor.x + 0.5 + dx / distance * reach * 0.55 - dy / distance * side * 0.08;
        const y = actor.y + 0.5 + dy / distance * reach * 0.55 + dx / distance * side * 0.08;
        this._effectLine([[x, y, actor.z + 0.48], [x - dx / distance * 0.18, y - dy / distance * 0.18, actor.z + 0.48]], color, 1);
      });
    }

    _drawProjectile(shot, time, color, actor) {
      if (shot.kind === 'rifle') {
        if (time < 0.68) {
          this.ctx.globalAlpha = .55 + .22 * time;
          this._effectLine([this._shotPoint(shot, 0), this._shotPoint(shot, 1)], color, 1.3, false, [4, 5]);
          this._drawTarget(shot.to, color);
          return;
        }
        const t = clamp((time - 0.68) / 0.32), head = this._shotPoint(shot, t);
        const tail = this._shotPoint(shot, Math.max(0, t - 0.38));
        this.ctx.globalAlpha = .28;
        this._effectLine([tail, head], color, 6);
        this.ctx.globalAlpha = .88;
        this._effectLine([this._shotPoint(shot, 0), head], color, 1.5);
        this.ctx.globalAlpha = 1;
        this._effectLine([tail, head], '#f1f8fc', 2.3);
        if (t < 0.45) {
          let muzzle = this._project(...this._shotPoint(shot, 0));
          if (actor) {
            const model = this.getMachineModel(actor), recoil = this._weaponRecoil(actor);
            const local = model.weapon.muzzle.map((value, axis) => value - model.weapon.axis[axis] * recoil);
            const cos = Math.cos(actor.heading || 0), sin = Math.sin(actor.heading || 0);
            muzzle = this._project(actor.x + 0.5 + local[0] * cos - local[1] * sin + (actor.recoil || 0), actor.y + 0.5 + local[0] * sin + local[1] * cos, actor.z + 0.035 + local[2]);
          }
          this.ctx.globalAlpha = 1 - t / 0.45;
          for (let n = 0; n < 3; n++) {
            const angle = n / 3 * TAU;
            this._effectStroke([[muzzle[0] + Math.cos(angle) * 2, muzzle[1] + Math.sin(angle) * 2], [muzzle[0] + Math.cos(angle) * 6, muzzle[1] + Math.sin(angle) * 6]], '#ffe2aa', 1.4);
          }
        }
        return;
      }
      const t = clamp(time), position = this._shotPoint(shot, t);
      const trail = Array.from({ length: 11 }, (_, index) => this._shotPoint(shot, clamp(t - .35 + index * .035)));
      this.ctx.globalAlpha = .38;
      this._effectLine(trail, color, 1.5);
      this.ctx.globalAlpha = .92;
      this._effectLine(trail.slice(-6), color, 2.1);
      this._effectLine(trail.slice(-3), '#f1f8fc', 2.45);
      this.ctx.globalAlpha = 1;
      const screen = this._project(...position);
      const r = 3.7;
      this._effectStroke([[screen[0] - r, screen[1]], [screen[0], screen[1] - r], [screen[0] + r, screen[1]], [screen[0], screen[1] + r]], '#f2f9fc', 1.8, true);
      const ground = this._project(position[0], position[1], 0.02);
      this.ctx.globalAlpha = 0.25;
      this._effectStroke([[ground[0] - 2, ground[1]], [ground[0] + 2, ground[1]]], color, 1);
    }

    _drawUse(actor, interaction, time, color) {
      if (interaction.type === 'hop' || interaction.type === 'jump') {
        if (interaction.role === 'staging') { this._drawStagingPulse(interaction, time, true); return; }
        this.ctx.globalAlpha = 1 - time;
        this._ring(actor.x + 0.5, actor.y + 0.5, this._unitHeight(actor) + 0.025, 0.18 + time * 0.4, color, 6, 1.1);
        return;
      }
      const tile = this._tile(interaction.y * this.level.width + interaction.x);
      const from = this._project(actor.x + 0.5, actor.y + 0.5, actor.z + 0.4);
      const to = this._project(interaction.x + 0.5, interaction.y + 0.5, this._surfaceHeight(tile) + 0.2);
      const t = ease(time), end = [mix(from[0], to[0], t), mix(from[1], to[1], t)];
      this.ctx.globalAlpha = 0.75;
      this._effectStroke([from, [mix(from[0], end[0], 0.45), mix(from[1], end[1], 0.45) - 4], end], color, 1.4);
      const radius = 4 + Math.sin(time * Math.PI) * 5;
      this._effectStroke([[to[0] - radius, to[1]], [to[0], to[1] - radius], [to[0] + radius, to[1]], [to[0], to[1] + radius]], '#e6b66b', 1.2, true);
    }

    _stagingInteraction(actor) {
      if (actor?.jumpRole === 'staging') {
        const path = this.transition?.path || [];
        const index = path.findIndex(step => step.jumpRole === 'staging' && step.stagingPair === actor.stagingPair);
        if (index > 0) return { type: 'jump', role: 'staging', stagingPair: path[index].stagingPair, x: path[index - 1].x, y: path[index - 1].y, target: { x: path[index].x, y: path[index].y } };
      }
      return this.transition?.interaction?.role === 'staging' ? this.transition.interaction : null;
    }

    _drawStagingPulse(interaction, time, fade = false) {
      const color = '#bdd1f0', radius = 0.24 + Math.sin(clamp(time) * Math.PI) * 0.25;
      const entry = (this.transition?.prepared?.features || this.transition?.before?.features || []).find(feature => feature.role === 'staging' && feature.x === interaction.x && feature.y === interaction.y);
      const pair = this._stagingLabel(interaction) || this._stagingLabel(entry || {});
      this.ctx.globalAlpha = fade ? (1 - time) * 0.85 : 0.85;
      [interaction, interaction.target].filter(Boolean).forEach(point => {
        const x = point.x + 0.5, y = point.y + 0.5, z = this._unitHeight(point) + 0.06;
        this._effectLine([[x - radius, y, z], [x, y - radius, z], [x + radius, y, z], [x, y + radius, z]], color, 1.4, true);
      });
      const target = interaction.target || interaction;
      const label = this._project(target.x + 0.5, target.y + 0.5, this._unitHeight(target) + 1.1);
      this._label(pair ? `STAGING LINK ${pair}` : 'STAGING LINK', label, color, 9);
      this._label('MOVEMENT SPENT', [label[0], label[1] + 12], '#91a6c0', 8);
    }

    _drawImpact(time, color) {
      const transition = this.transition, t = clamp(time), opacity = 1 - t;
      const impact = transition.impact;
      const feedback = transition.feedback?.kind;
      const ctx = this.ctx;
      if (impact) {
        const x = impact.x + 0.5, y = impact.y + 0.5, z = (impact.z || 0) + 0.04;
        const blast = impact.kind === 'bombard' || impact.kind === 'explosive';
        if (blast) {
          const radius = Math.max(0.4, impact.radius || 1) * (0.2 + ease(t) * 0.8);
          ctx.globalAlpha = opacity * 0.9;
          this._ring(x, y, z, radius, '#f3dca7', 10, 1.7);
          if (t < 0.6) {
            ctx.globalAlpha = (1 - t / 0.6) * 0.6;
            this._ring(x, y, z + t * 0.55, radius * 0.45, color, 6, 1.1);
          }
          ctx.globalAlpha = opacity;
          for (let i = 0; i < 6; i++) {
            const a = i / 6 * TAU + 0.2, radial = radius * (0.55 + t * 0.5);
            const h = Math.sin(t * Math.PI) * (0.35 + i % 3 * 0.18);
            const start = [x + Math.cos(a) * radial, y + Math.sin(a) * radial, z + h];
            const end = [start[0] + Math.cos(a) * 0.18, start[1] + Math.sin(a) * 0.18, start[2] + 0.1];
            this._effectLine([start, end], i % 2 ? color : '#f3dca7', 1.4);
          }
        } else if (feedback === 'blocked') {
          const at = this._project(x, y, z), radius = 4 + ease(t) * 3;
          ctx.globalAlpha = opacity;
          this._effectStroke([[at[0] - radius, at[1] - 3], [at[0] + radius, at[1] - 3]], '#e6b66b', 1.7);
          this._effectStroke([[at[0] - radius, at[1] + 1], [at[0] + radius, at[1] + 1]], '#e6b66b', 1.2);
          this._effectStroke([[at[0] - 3, at[1] - 5], [at[0] - 6 - t * 4, at[1] - 8 - t * 3]], '#d3b487', 1.1);
          this._effectStroke([[at[0] + 3, at[1] - 5], [at[0] + 6 + t * 4, at[1] - 8 - t * 3]], '#d3b487', 1.1);
        } else if (feedback === 'miss') {
          const at = this._project(x, y, z), radius = 4 + ease(t) * 3;
          ctx.globalAlpha = opacity * 0.7;
          this._effectStroke([[at[0] - radius, at[1] - radius], [at[0] + radius, at[1] + radius]], '#8b9ba9', 1, false, [2, 3]);
          this._effectStroke([[at[0] + radius, at[1] - radius], [at[0] - radius, at[1] + radius]], '#8b9ba9', 1, false, [2, 3]);
        } else {
          // Direct-contact weapons create a tiny hit spark, never a splash radius.
          const at = this._project(x, y, z), radius = 2 + ease(t) * 5;
          ctx.globalAlpha = opacity;
          for (let n = 0; n < 4; n++) {
            const angle = n / 4 * TAU + 0.4;
            this._effectStroke([[at[0] + Math.cos(angle) * radius, at[1] + Math.sin(angle) * radius], [at[0] + Math.cos(angle) * (radius + 3), at[1] + Math.sin(angle) * (radius + 3)]], impact.kind === 'rifle' ? '#e6f1f7' : '#eec695', 1.2);
          }
        }
        if (feedback === 'blocked' || feedback === 'miss') {
          const at = this._project(x, y, z);
          ctx.globalAlpha = opacity;
          this._label(feedback.toUpperCase(), [at[0], at[1] - 16 - t * 9], feedback === 'blocked' ? '#e6b66b' : '#9eafbd', 9);
        }
      }
      (transition.hits || []).forEach((hit, index) => {
        const unit = (transition.after?.units || []).find(candidate => candidate.id === hit.unitId)
          || (transition.before?.units || this.battle.units || []).find(candidate => candidate.id === hit.unitId);
        if (!unit) return;
        const at = hit.to || unit, z = this._unitHeight(at) + 0.85;
        const screen = this._project(at.x + 0.5, at.y + 0.5, z);
        ctx.globalAlpha = clamp(1.4 - t * 1.4);
        this._label(hit.shielded ? `−${hit.damage}  SHIELD` : `−${hit.damage}`, [screen[0], screen[1] - 16 - t * 25 - index % 2 * 4], hit.shielded ? '#b8dcf4' : '#ffb2a4', 14);
        if (hit.shielded) {
          ctx.globalAlpha = opacity;
          const r = 9 + t * 12;
          this._effectStroke(Array.from({ length: 6 }, (_, n) => [screen[0] + Math.cos(n / 6 * TAU) * r, screen[1] + 12 + Math.sin(n / 6 * TAU) * r]), '#b8dcf4', 1.3, true);
        }
        if (hit.killed) {
          ctx.globalAlpha = opacity;
          const unitColor = TEAM_COLORS[this._playerIndex(unit.player)];
          for (let i = 0; i < 3; i++) {
            const angle = i / 3 * TAU;
            const x = at.x + 0.5 + Math.cos(angle) * t * 0.65, y = at.y + 0.5 + Math.sin(angle) * t * 0.65;
            this._effectLine([[x, y, z - 0.5 + Math.sin(t * Math.PI) * 0.3], [x + 0.12, y + 0.07, z - 0.38 + Math.sin(t * Math.PI) * 0.3]], unitColor, 1.3);
          }
          this._label('OFFLINE', [screen[0], screen[1] + 8 - t * 10], unitColor, 8);
        }
      });
      (transition.pickups || []).forEach(pickup => this._drawPickupBurst(pickup, t));
      (transition.destroyed || []).forEach((item, index) => {
        ctx.globalAlpha = opacity * 0.7;
        for (let n = 0; n < 3; n++) {
          const a = (n / 3 + index * 0.3) * TAU, distance = 0.2 + t * 0.55;
          const x = item.x + 0.5 + Math.cos(a) * distance, y = item.y + 0.5 + Math.sin(a) * distance;
          const z = Math.max(0, Math.sin(t * Math.PI) * 0.6);
          this._effectLine([[x, y, z], [x + Math.cos(a + 1) * 0.16, y + Math.sin(a + 1) * 0.16, z + 0.12]], '#9bbacb', 1.1);
        }
      });
      if (transition.interaction && !impact) {
        const interaction = transition.interaction;
        if (interaction.role === 'staging') this._drawStagingPulse(interaction, t, true);
        else {
          ctx.globalAlpha = opacity;
          const tile = this._tile(interaction.y * this.level.width + interaction.x);
          this._ring(interaction.x + 0.5, interaction.y + 0.5, this._surfaceHeight(tile) + 0.05, 0.2 + ease(t) * 0.55, '#e6b66b', 8, 1.2);
          if (interaction.target) {
            const target = interaction.target;
            const targetTile = this._tile(target.y * this.level.width + target.x);
            this._ring(target.x + 0.5, target.y + 0.5, this._surfaceHeight(targetTile) + 0.05, 0.2 + ease(t) * 0.55, '#e6b66b', 8, 1.2);
          }
        }
      }
      const award = transition.relayAward, relay = transition.after?.relay;
      if (award && relay) {
        const x = relay.x + 0.5, y = relay.y + 0.5, z = this._unitHeight(relay) + 0.07;
        const color = TEAM_COLORS[this._playerIndex(award.player)], radius = 0.25 + ease(t) * 0.65;
        ctx.globalAlpha = opacity;
        this._effectLine([[x - radius, y, z], [x, y - radius, z], [x + radius, y, z], [x, y + radius, z]], color, 1.4, true);
        const label = this._project(x, y, z + 1.1 + t * 0.35);
        this._label(`P${award.player} +${award.points} RELAY`, label, color, 10);
      }
    }

    _drawPickupBurst(pickup, time) {
      const unit = (this.transition.after?.units || []).find(candidate => candidate.id === pickup.unitId);
      const x = (pickup.x ?? unit?.x ?? 0) + 0.5, y = (pickup.y ?? unit?.y ?? 0) + 0.5;
      const z = unit ? this._unitHeight(unit) : 0;
      const p = this._project(x, y, z + 0.7 + time * 0.7);
      const r = 3 + time * 3;
      this.ctx.globalAlpha = 1 - time;
      const type = pickup.type === 'overcharge' ? 'empower' : pickup.type;
      const color = '#dce8f1';
      this._effectStroke([[p[0] - r, p[1] - r * 1.4], [p[0] + r * 0.5, p[1] - r * 1.4], [p[0] + r, p[1] - r * 0.9], [p[0] + r, p[1] + r * 1.4], [p[0] - r, p[1] + r * 1.4]], color, 1.1, true);
      this._drawCardSymbol(type, p, r * 0.8, color);
      this._label(`+ ${type.toUpperCase()} CARD`, [p[0], p[1] - 16], color, 8);
    }
  }

  global.BattleRenderer = BattleRenderer;
})(window);
