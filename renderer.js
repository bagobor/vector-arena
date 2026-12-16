/* Sparse, event-driven Canvas2D renderer. All arena surfaces remain unfilled. */
(function (global) {
  'use strict';
  const TEAM_COLORS = ['#42f5ed', '#ff667b', '#b4f866', '#c69aff'];
  const TEAM_SYMBOLS = ['○', '△', '□', '◇'];
  const COLORS = { ground: '#30476e', edge: '#6083b6', raised: '#9cc9f6', side: '#334e78', amber: '#ffca58' };
  const FEATURE_COLORS = { repair: '#64ffac', shield: '#67cfff', overcharge: '#ffdb6c', empower: '#ffdb6c',
    explosive: '#ff7956', jump: '#83a8ff', switch: '#e39cff' };
  const TAU = Math.PI * 2;
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

  class ArenaRenderer {
    constructor(canvas, callbacks = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.callbacks = callbacks;
      this.level = null;
      this.options = { view: 'iso', grid: false, connections: false, units: true, features: true, heatmap: false, spawnZones: true };
      this.metrics = { segments: 0, tilesDrawn: 0 };
      this.angle = Math.PI / 4;
      this.zoom = 1;
      this.pan = { x: 0, y: 0 };
      this.progress = null;
      this.selected = null;
      this.hovered = null;
      this.path = [];
      this.hitShapes = [];
      this.listeners = [];
      this.pending = null;
      this.destroyed = false;
      this._bindEvents();
      this.observer = new ResizeObserver(() => this._resize());
      this.observer.observe(canvas);
      this._resize();
    }

    setLevel(level) {
      this.level = level;
      this.selected = null;
      this.hovered = null;
      this.path = [];
      this.progress = null;
      this.traceOrder = new Map();
      this.traceEntropy = new Map();
      (level?.trace || []).forEach((step, order) => {
        this.traceOrder.set(step.index, order);
        this.traceEntropy.set(step.index, step.entropy);
      });
      this.resetView();
    }
    setOptions(options) { Object.assign(this.options, options); this._requestDraw(); }
    setProgress(count) { this.progress = count == null ? null : Math.max(0, count); this._requestDraw(); }
    selectCell(index) { this.selected = index; this._requestDraw(); }
    showPath(indices) { this.path = indices || []; this._requestDraw(); }
    resetView() { this.angle = Math.PI / 4; this.zoom = 1; this.pan = { x: 0, y: 0 }; this._requestDraw(); }
    rotate(delta) { this.angle += delta; this._requestDraw(); }
    zoomBy(factor) { this.zoom = clamp(this.zoom * factor, 0.45, 3.8); this._requestDraw(); }
    toDataURL() { this._draw(); return this.canvas.toDataURL('image/png'); }
    destroy() {
      this.destroyed = true;
      this.observer.disconnect();
      this._machineModelCache?.clear();
      if (this.pending != null) cancelAnimationFrame(this.pending);
      this.listeners.forEach(([name, fn, opts]) => this.canvas.removeEventListener(name, fn, opts));
    }

    _bindEvents() {
      const listen = (name, fn, options) => {
        this.canvas.addEventListener(name, fn, options);
        this.listeners.push([name, fn, options]);
      };
      this.canvas.style.touchAction = 'none';
      listen('pointerdown', event => {
        if (event.button !== 0 && event.pointerType === 'mouse') return;
        this.drag = { id: event.pointerId, x: event.clientX, y: event.clientY, px: this.pan.x, py: this.pan.y, moved: false };
        this.canvas.setPointerCapture(event.pointerId);
        this.canvas.style.cursor = 'grabbing';
      });
      listen('pointermove', event => {
        if (this.drag && this.drag.id === event.pointerId) {
          const dx = event.clientX - this.drag.x, dy = event.clientY - this.drag.y;
          if (Math.hypot(dx, dy) > 4) this.drag.moved = true;
          if (this.drag.moved) {
            this.pan = { x: this.drag.px + dx, y: this.drag.py + dy };
            this._requestDraw();
          }
          return;
        }
        const index = this._pick(event);
        if (index !== this.hovered) {
          this.hovered = index;
          this.callbacks.onHover?.(index);
          this._requestDraw();
        }
        this.canvas.style.cursor = index == null ? 'grab' : 'pointer';
      });
      listen('pointerup', event => {
        if (!this.drag || this.drag.id !== event.pointerId) return;
        const wasMoved = this.drag.moved;
        this.drag = null;
        if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId);
        this.canvas.style.cursor = 'grab';
        if (!wasMoved) this.callbacks.onSelect?.(this._pick(event));
      });
      listen('pointercancel', () => { this.drag = null; this.canvas.style.cursor = 'grab'; });
      listen('pointerleave', () => {
        if (!this.drag) {
          this.hovered = null;
          this.callbacks.onHover?.(null);
          this._requestDraw();
        }
      });
      listen('wheel', event => {
        event.preventDefault();
        const oldZoom = this.zoom;
        this.zoom = clamp(this.zoom * Math.exp(-event.deltaY * 0.001), 0.45, 3.8);
        const box = this.canvas.getBoundingClientRect();
        const x = event.clientX - box.left - this.width / 2;
        const y = event.clientY - box.top - this.height * 0.52;
        const ratio = this.zoom / oldZoom;
        this.pan.x = x - (x - this.pan.x) * ratio;
        this.pan.y = y - (y - this.pan.y) * ratio;
        this._requestDraw();
      }, { passive: false });
    }

    _resize() {
      const rect = this.canvas.getBoundingClientRect();
      this.width = Math.max(1, rect.width);
      this.height = Math.max(1, rect.height);
      this.dpr = Math.min(global.devicePixelRatio || 1, 2);
      this.canvas.width = Math.round(this.width * this.dpr);
      this.canvas.height = Math.round(this.height * this.dpr);
      this._requestDraw();
    }
    _requestDraw() {
      if (this.pending != null || this.destroyed) return;
      this.pending = requestAnimationFrame(() => { this.pending = null; this._draw(); });
    }
    _project(x, y, z = 0) {
      const xx = x - this.level.width / 2, yy = y - this.level.height / 2;
      const rx = xx * this.cos - yy * this.sin, ry = xx * this.sin + yy * this.cos;
      return [this.width / 2 + this.pan.x + rx * this.scale,
        this.height * 0.52 + this.pan.y + (ry * this.yScale - z * this.zScale) * this.scale];
    }
    _depth(x, y) { return x * this.sin + y * this.cos; }
    _revealed(index) { return this.progress == null || !this.traceOrder.has(index) || this.traceOrder.get(index) < this.progress; }
    _tile(index) {
      const raw = this.level.tiles[index];
      if (typeof raw === 'object') return raw;
      return global.ArenaGenerator?.TILES?.find(t => t.id === raw) || { id: raw, kind: 'ground', height: 0, walkable: true, rotation: 0 };
    }
    _surfaceHeight(tile, u = 0.5, v = 0.5) {
      if (tile.kind === 'ramp') {
        const rotation = ((tile.rotation || 0) % 360 + 360) % 360;
        return rotation === 0 ? 1 - v : rotation === 90 ? u : rotation === 180 ? v : 1 - u;
      }
      return tile.kind === 'gap' ? 0 : Math.max(0, tile.height || 0);
    }
    _surface(index, inset = 0) {
      const x = index % this.level.width, y = Math.floor(index / this.level.width), tile = this._tile(index);
      return [[inset, inset], [1 - inset, inset], [1 - inset, 1 - inset], [inset, 1 - inset]]
        .map(([u, v]) => [x + u, y + v, this._surfaceHeight(tile, u, v)]);
    }
    // Keep the core at full resolution and let only the bright wire emit light.
    // Canvas shadows use device pixels even when the context has a DPR transform.
    _paint(color, width, glow) {
      const ctx = this.ctx;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      if (!glow) { ctx.stroke(); return; }
      const spread = (this.dpr || 1) * clamp(this.scale / 35, .55, 1.1);
      ctx.save();
      ctx.shadowColor = color.slice(0, 7) + (color.length === 9 ? '35' : '75');
      ctx.shadowBlur = spread * glow;
      ctx.stroke();
      ctx.restore();
    }
    _stroke(points, color, width = 1, closed = false, dash = [], glow = 0) {
      if (points.length < 2) return;
      const ctx = this.ctx;
      ctx.beginPath();
      points.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
      if (closed) ctx.closePath();
      ctx.setLineDash(dash);
      this._paint(color, width, glow);
      ctx.setLineDash([]);
      this.metrics.segments += points.length - 1 + Number(closed);
    }
    _segments(lines, color, width = 1, glow = 0) {
      const ctx = this.ctx;
      ctx.beginPath();
      for (const [a, b] of lines) { ctx.moveTo(...a); ctx.lineTo(...b); }
      this._paint(color, width, glow);
      this.metrics.segments += lines.length;
    }
    _line3(points, color, width = 1, closed = false, dash = [], glow = 0) {
      this._stroke(points.map(p => this._project(...p)), color, width, closed, dash, glow);
    }
    _label(text, position, color, size = 10, align = 'center') {
      const ctx = this.ctx;
      ctx.font = `600 ${size}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = align;
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#060b17';
      ctx.strokeText?.(text, position[0], position[1]);
      ctx.fillStyle = color;
      ctx.fillText(text, position[0], position[1]);
    }

    _draw() {
      if (this.destroyed) return;
      const ctx = this.ctx;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, this.width, this.height);
      ctx.fillStyle = '#060b17';
      if (ctx.createRadialGradient) {
        const light = ctx.createRadialGradient(this.width * .5, this.height * .48, 0, this.width * .5, this.height * .48, this.width * .62);
        light.addColorStop(0, '#101f40');
        light.addColorStop(1, '#050b19');
        ctx.fillStyle = light;
      }
      ctx.fillRect(0, 0, this.width, this.height);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      this.metrics = { segments: 0, tilesDrawn: 0 };
      this.hitShapes = [];
      if (!this.level) {
        this._label('GENERATE AN ARENA', [this.width / 2, this.height / 2], '#708898', 12);
        return;
      }
      this.cos = Math.cos(this.angle);
      this.sin = Math.sin(this.angle);
      this.yScale = this.options.view === 'top' ? 1 : clamp(this.height / this.width * 0.93, 0.47, 0.69);
      this.zScale = this.options.view === 'top' ? 0 : 0.78;
      const extentX = Math.abs(this.cos) * this.level.width + Math.abs(this.sin) * this.level.height;
      const extentY = (Math.abs(this.sin) * this.level.width + Math.abs(this.cos) * this.level.height) * this.yScale;
      const pad = clamp(Math.min(this.width, this.height) * .04, 13, 30);
      // Leave room above the back corner for the tallest pillar and below the front for the frame.
      const fit = Math.min((this.width - 2 * pad) / (extentX + .35),
        (this.height * .52 - pad) / (extentY / 2 + 1.1 * this.zScale),
        (this.height * .48 - pad) / (extentY / 2 + .47 * this.zScale));
      this.scale = fit * this.zoom;
      this.scale = Math.max(3, this.scale);
      this._drawBoard();
      if (this.options.connections) this._drawConnections();
      if (this.options.spawnZones) this._drawSpawnZones();
      const order = this.level.tiles.map((_, index) => index).sort((a, b) =>
        this._depth(a % this.level.width, Math.floor(a / this.level.width)) - this._depth(b % this.level.width, Math.floor(b / this.level.width)));
      const featuresAt = new Map();
      (this.level.features || []).forEach(feature => {
        const i = feature.y * this.level.width + feature.x;
        if (!featuresAt.has(i)) featuresAt.set(i, []);
        featuresAt.get(i).push(feature);
      });
      const unitsAt = new Map();
      (this.level.spawns || []).forEach((spawn, playerIndex) => (spawn.units || []).forEach(unit => {
        const i = unit.y * this.level.width + unit.x;
        if (!unitsAt.has(i)) unitsAt.set(i, []);
        unitsAt.get(i).push({ ...unit, playerIndex });
      }));
      for (const index of order) {
        const tile = this._tile(index);
        const x = index % this.level.width, y = Math.floor(index / this.level.width);
        if (!this._revealed(index)) {
          this._line3([[x + 0.45, y + 0.5, 0], [x + 0.55, y + 0.5, 0]], '#344753');
          this.hitShapes.push({ index, polygon: [[x, y, 0], [x + 1, y, 0], [x + 1, y + 1, 0], [x, y + 1, 0]].map(p => this._project(...p)) });
          continue;
        }
        this.metrics.tilesDrawn++;
        this._drawTile(index, tile, x, y);
        if (this.options.heatmap) this._drawEntropy(index, x, y, tile);
        if (this.options.features) (featuresAt.get(index) || []).forEach(feature => this._drawFeature(feature, tile));
        if (this.options.units) (unitsAt.get(index) || []).forEach(unit => this._drawUnit(unit, tile));
      }
      this._drawPath();
      if (this.hovered != null && this.hovered !== this.selected) this._drawHighlight(this.hovered, '#7793a6', 1);
      if (this.selected != null) this._drawHighlight(this.selected, '#e8f8ff', 1.8);
      this._drawCompass();
    }

    _drawBoard() {
      const { width: w, height: h } = this.level;
      const corners = [[0, 0], [w, 0], [w, h], [0, h]];
      const dots = [], ticks = [], seams = [], feet = [];
      // A faint fixed registration field separates the floating board from the viewport.
      const pitch = Math.max(34, Math.ceil(this.width / 35));
      for (let i = 0; i < this.width / pitch; i++) for (let j = 0; j < this.height / pitch; j++) {
        const px = (i + .5) * pitch, py = (j + .5) * pitch;
        const size = (i + 3 * j) % 7 ? .35 : 1;
        dots.push([[px - size, py], [px + size, py]]);
      }
      this._segments(dots, '#1b2c49', 1);
      if (this.zScale) {
        this._line3(corners.map(([x, y]) => [x, y, -.38]), '#354d7f', 1.2, true);
        this._line3(corners.map(([x, y]) => [x, y, -.26]), '#1d3056', 1.1, true);
      }
      this._line3(corners, '#719cd9', 1.2, true);
      for (let edge = 0; edge < 4; edge++) {
        const [x, y] = corners[edge], [endX, endY] = corners[(edge + 1) % 4];
        const length = edge % 2 ? h : w, dx = (endX - x) / length, dy = (endY - y) / length;
        const p = (along, inset, z = 0) => [x + dx * along - dy * inset, y + dy * along + dx * inset, z];
        const screen = (...args) => this._project(...p(...args));
        const spawn = (this.level.spawns || []).find(s => [s.y === 1, s.x === w - 2, s.y === h - 2, s.x === 1][edge]);
        const accent = spawn ? TEAM_COLORS[spawn.player - 1] : '#7199e1';
        const mid = spawn ? (spawn.x + .5 - x) * dx + (spawn.y + .5 - y) * dy : length / 2;
        const radius = Math.min(length * .34, mid - .65, length - mid - .65);
        for (let i = 0; i < length; i++) {
          ticks.push([screen(i, 0), screen(i, i % 3 ? .07 : .16)]);
          if (this.zScale && i % 2 === 0) seams.push([screen(i, 0), screen(i, 0, -.38)]);
        }
        this._line3([p(.75, .12), p(length - .75, .12)], '#213863', 1);
        for (const sign of [-1, 1]) {
          const start = mid + .2 * sign, end = mid + radius * sign;
          const rail = [p(start, 0), p(end, 0), p(end + .16 * sign, .12)];
          this._line3(rail, accent, 1.65, false, [], 4.5);
          this._line3(rail, '#e1faff55', .55);
          if (this.zScale) this._line3([p(start, 0, -.26), p(end, 0, -.26)], accent + 'b0', 1.15);
        }
        this._line3([p(mid - .13, -.04), p(mid, .15), p(mid + .13, -.04)], accent, 1.8);
        feet.push([screen(0, 0), screen(.57, 0)], [screen(0, 0), screen(0, .57)]);
        if (this.zScale) feet.push([screen(0, 0), screen(0, 0, -.38)]);
      }
      this._segments(seams, '#405888', .85);
      this._segments(ticks, '#8facdb', 1.1);
      this._segments(feet, '#c6e6ff', 1.6);
      if (this.options.grid) {
        for (let x = 1; x < w; x++) this._line3([[x, 0, 0], [x, h, 0]], '#1e3554');
        for (let y = 1; y < h; y++) this._line3([[0, y, 0], [w, y, 0]], '#1e3554');
      }
      const nodes = [], crossSize = clamp(this.scale * .04, .8, 1.8);
      for (let x = 1; x < w; x++) for (let y = 1; y < h; y++) {
        const [px, py] = this._project(x, y);
        nodes.push([[px - crossSize, py], [px + crossSize, py]]);
        if (this.scale > 24) nodes.push([[px, py - crossSize], [px, py + crossSize]]);
      }
      this._segments(nodes, '#466795', .85);
    }

    _drawTile(index, tile, x, y) {
      const z = this._surfaceHeight(tile), surface = this._surface(index);
      this.hitShapes.push({ index, polygon: surface.map(p => this._project(...p)) });
      if (tile.kind === 'ground') {
        // Only draw boundaries touching gaps: open floor remains visually quiet.
        const neighbors = [[0, -1], [1, 0], [0, 1], [-1, 0]];
        neighbors.forEach(([dx, dy], edge) => {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= this.level.width || ny >= this.level.height) return;
          const ni = ny * this.level.width + nx;
          if (this._revealed(ni) && this._tile(ni).kind === 'gap') this._line3([surface[edge], surface[(edge + 1) % 4]], COLORS.ground);
        });
      } else if (tile.kind === 'gap') {
        // Broken corner marks communicate void without a surface or a dense grid.
        const m = 0.2;
        [[0, 0, 1, 1], [1, 0, -1, 1], [1, 1, -1, -1], [0, 1, 1, -1]].forEach(([u, v, du, dv]) =>
          this._line3([[x + u + du * m, y + v, 0], [x + u, y + v, 0], [x + u, y + v + dv * m, 0]], '#644c79', 1.1));
        const low = [[.28, .46], [.5, .66], [.72, .46]];
        this._line3(low.map(([u, v]) => [x + u, y + v, -.14]), '#754e76', 1);
      } else if (tile.kind === 'platform') {
        // Shared same-height edges disappear, yielding continuous elevated terraces.
        const neighbors = [[0, -1], [1, 0], [0, 1], [-1, 0]];
        neighbors.forEach(([dx, dy], edge) => {
          const nx = x + dx, ny = y + dy;
          const neighbor = nx >= 0 && ny >= 0 && nx < this.level.width && ny < this.level.height ? ny * this.level.width + nx : -1;
          if (neighbor >= 0 && this._revealed(neighbor) && this._tile(neighbor).kind === 'platform') return;
          const a = surface[edge], b = surface[(edge + 1) % 4];
          this._line3([[a[0], a[1], 0], a, b, [b[0], b[1], 0]], COLORS.side, 0.9);
          if (this.zScale) this._line3([[a[0], a[1], .82], [b[0], b[1], .82]], '#6079ac', .9);
          this._line3([a, b], COLORS.raised, 1.2, false, [], 3);
          this.hitShapes.push({ index, polygon: [[a[0], a[1], 0], a, b, [b[0], b[1], 0]].map(p => this._project(...p)) });
        });
      } else if (tile.kind === 'ramp') {
        this._line3(surface, COLORS.raised, 1.15, true, [], 3);
        surface.forEach(point => { if (point[2]) this._line3([[point[0], point[1], 0], point], COLORS.side); });
        const heading = ((tile.rotation || 0) * Math.PI) / 180;
        const dx = Math.sin(heading) * 0.23, dy = -Math.cos(heading) * 0.23;
        const arrow = [[0.5 - dx, 0.5 - dy], [0.5 + dx, 0.5 + dy]];
        this._line3(arrow.map(([u, v]) => [x + u, y + v, this._surfaceHeight(tile, u, v) + 0.02]), '#638899');
        const tip = arrow[1], base = [0.5 + dx * 0.25, 0.5 + dy * 0.25];
        this._line3([[base[0] + dy * 0.45, base[1] - dx * 0.45], tip, [base[0] - dy * 0.45, base[1] + dx * 0.45]].map(([u, v]) => [x + u, y + v, this._surfaceHeight(tile, u, v) + 0.02]), '#638899');
      } else if (tile.kind === 'bridge') {
        const rotated = (tile.rotation || 0) % 180 === 90;
        const point = (u, v, height = 0) => rotated ? [x + v, y + u, height] : [x + u, y + v, height];
        this._line3([point(0.2, 0), point(0.2, 1), point(0.8, 1), point(0.8, 0)], COLORS.edge, 1.1, true);
        [0.2, 0.8].forEach(u => this._line3([point(u, 0), point(u, 0, 0.13), point(u, 1, 0.13), point(u, 1)], '#58e8f4', 1.5, false, [], 4));
        [.2, .4, .6, .8].forEach(v => this._line3([point(0.2, v), point(0.8, v)], COLORS.edge, 0.95));
      } else if (tile.kind === 'cover') {
        const rotation = (tile.rotation || 0) * Math.PI / 180;
        const local = (u, v, height) => [x + 0.5 + u * Math.cos(rotation) - v * Math.sin(rotation), y + 0.5 + u * Math.sin(rotation) + v * Math.cos(rotation), height];
        const bottom = [[-0.34, -0.22], [0.34, -0.22], [0.34, 0.22], [-0.34, 0.22]].map(([u, v]) => local(u, v, 0));
        const top = [[-0.29, -0.16], [0.29, -0.16], [0.29, 0.16], [-0.29, 0.16]].map(([u, v]) => local(u, v, z));
        this._line3(bottom, COLORS.side, 0.9, true);
        this._line3(top, COLORS.raised, 1.15, true, [], 3);
        top.forEach((p, n) => this._line3([bottom[n], p], COLORS.edge));
        this._line3([local(-0.2, 0, z + 0.005), local(0.2, 0, z + 0.005)], '#729ee9', 1.45);
        this.hitShapes.push({ index, polygon: this._convexHull([...top, ...bottom].map(p => this._project(...p))) });
      } else if (tile.kind === 'pillar') {
        const bottom = [], top = [];
        for (let n = 0; n < 6; n++) {
          const a = TAU * n / 6;
          bottom.push([x + 0.5 + Math.cos(a) * 0.24, y + 0.5 + Math.sin(a) * 0.24, 0]);
          top.push([x + 0.5 + Math.cos(a) * 0.24, y + 0.5 + Math.sin(a) * 0.24, z]);
        }
        this._line3(bottom, COLORS.side, 1.1, true);
        top.forEach((p, n) => this._line3([bottom[n], p], n % 2 ? COLORS.side : COLORS.edge, .95));
        if (this.zScale) this._line3(top.map(([u, v]) => [u, v, z - .2]), COLORS.edge, 1, true);
        this._line3(top, COLORS.raised, 1.35, true, [], 3.5);
        this._line3(top.map(([u, v]) => [(u + x + .5) / 2, (v + y + .5) / 2, z]), '#839fdb', 1, true);
        this.hitShapes.push({ index, polygon: this._convexHull([...top, ...bottom].map(p => this._project(...p))) });
      }
    }

    _drawConnections() {
      const w = this.level.width, h = this.level.height;
      for (let i = 0; i < this.level.tiles.length; i++) {
        if (!this._revealed(i)) continue;
        const tile = this._tile(i);
        if (!tile.walkable) continue;
        const x = i % w, y = Math.floor(i / w);
        [[1, 0, 1, 3], [0, 1, 2, 0]].forEach(([dx, dy, from, to]) => {
          if (x + dx >= w || y + dy >= h) return;
          const ni = (y + dy) * w + x + dx, other = this._tile(ni);
          if (!this._revealed(ni) || !other.walkable) return;
          const a = tile.edges?.[from] ?? null, b = other.edges?.[to] ?? null;
          if (a == null || b == null || a !== b) return;
          this._line3([[x + 0.5, y + 0.5, this._surfaceHeight(tile) + 0.025], [x + dx + 0.5, y + dy + 0.5, this._surfaceHeight(other) + 0.025]], '#31514d', 0.8, false, [2, 4]);
        });
      }
    }

    _drawSpawnZones() {
      (this.level.spawns || []).forEach((spawn, index) => {
        const color = TEAM_COLORS[index % 4];
        const x = spawn.x, y = spawn.y;
        const ci = y * this.level.width + x;
        if (!this._revealed(ci)) return;
        const z = this._surfaceHeight(this._tile(ci)) + 0.012;
        const radius = 0.64, corner = 0.21;
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([dx, dy]) => {
          const px = x + 0.5 + dx * radius, py = y + 0.5 + dy * radius;
          this._line3([[px - dx * corner, py, z], [px, py, z], [px, py - dy * corner, z]], color, 1.2);
        });
        const p = this._project(x + 0.5, y + 0.5, z);
        this._label(`${TEAM_SYMBOLS[index % 4]} P${index + 1}`, [p[0], p[1] + 20], color, 10);
      });
    }

    getMachineModel(unit) {
      const seed = String(this.level?.seed ?? '0');
      if (!this._machineModelCache || this._machineModelSeed !== seed) {
        this._machineModelCache = new Map();
        this._machineModelSeed = seed;
      }
      const key = global.MachineModels.seedFor(seed, unit);
      if (!this._machineModelCache.has(key)) this._machineModelCache.set(key, global.MachineModels.create(unit.type, key));
      return this._machineModelCache.get(key);
    }

    _drawMachineGeometry(unit, point, color, options = {}) {
      const model = this.getMachineModel(unit);
      const animated = Object.values(options).some(value => Number.isFinite(value) && value !== 0);
      const geometry = animated ? global.MachineModels.pose(model, options) : model;
      // Draw the machinery in depth layers so small wheel and tread details stay distinct.
      const weight = clamp(this.scale / 35, .75, 1.2);
      const layers = [[], [], [], []];
      for (const line of geometry.lines) {
        const hardware = line.group === 'weapon' || line.group === 'ram';
        const tier = hardware ? (line.width >= 1.5 ? 3 : 2) : line.width < 1.2 ? 0 : line.width < 1.5 ? 1 : 2;
        const vertices = line.points.map(vertex => this._project(...point(...vertex)));
        for (let i = 1; i < vertices.length; i++) layers[tier].push([vertices[i - 1], vertices[i]]);
        if (line.closed) layers[tier].push([vertices.at(-1), vertices[0]]);
      }
      this._segments(layers[2], color + '22', 2.65 * weight);
      this._segments(layers[0], color + '78', .95 * weight);
      this._segments(layers[1], color + 'cd', 1.18 * weight);
      this._segments(layers[2], color, 1.42 * weight, 3);
      this._segments(layers[3], '#e8fbff', 1.18 * weight);
      return model;
    }

    _drawUnit(unit, tile) {
      const x = unit.x + 0.5, y = unit.y + 0.5, z = this._surfaceHeight(tile) + 0.035;
      const color = TEAM_COLORS[unit.playerIndex % 4];
      const point = (u, v, height) => [x + u, y + v, z + height];
      const model = this._drawMachineGeometry(unit, point, color);
      const label = this._project(x, y, z + model.height);
      this._label(unit.type === 'pikeman' ? 'P' : unit.type === 'bombardier' ? 'B' : 'R', [label[0], label[1] - 9], color, 8);
      const hitCorners = [], bounds = model.bodyBounds;
      [bounds.min[0], bounds.max[0]].forEach(u => [bounds.min[1], bounds.max[1]].forEach(v => [0, bounds.max[2]].forEach(height => hitCorners.push(this._project(...point(u, v, height))))));
      this.hitShapes.push({ index: unit.y * this.level.width + unit.x, polygon: this._convexHull(hitCorners) });
    }

    _drawFeature(feature, tile) {
      const x = feature.x + 0.5, y = feature.y + 0.5, z = this._surfaceHeight(tile) + 0.04;
      const pickup = ['repair', 'shield', 'overcharge', 'empower'].includes(feature.type);
      const staging = feature.type === 'jump' && feature.role === 'staging';
      const color = staging ? '#a4bbff' : FEATURE_COLORS[feature.type] || COLORS.amber;
      const point = this._project(x, y, z + (pickup ? 0.22 : 0.1));
      const radius = clamp(this.scale * 0.18, 4.5, 11);
      const xy = (u, v) => [point[0] + u * radius, point[1] + v * radius];
      if (pickup) {
        const card = [xy(-1.05, -1.4), xy(0.55, -1.4), xy(1.05, -0.9), xy(1.05, 1.4), xy(-1.05, 1.4)];
        this._stroke(card, '#060b17', 3.1, true);
        this._stroke(card, color + 'd0', 1.2, true, [], 4);
        this._stroke([xy(-.6, 1.85), xy(.6, 1.85)], color + '92', 1.3);
      }
      if (feature.type === 'repair') {
        this._stroke([xy(-0.75, 0), xy(0.75, 0)], color, 1.7, false, [], 4);
        this._stroke([xy(0, -0.75), xy(0, 0.75)], color, 1.7, false, [], 4);
      } else if (feature.type === 'shield') {
        this._stroke([xy(-0.7, -0.7), xy(0.7, -0.7), xy(0.6, 0.25), xy(0, 0.9), xy(-0.6, 0.25)], color, 1.35, true, [], 4);
      } else if (feature.type === 'overcharge' || feature.type === 'empower') {
        this._stroke([xy(0.25, -1), xy(-0.6, 0.15), xy(0.1, 0.15), xy(-0.25, 1), xy(0.65, -0.15), xy(0, -0.15)], color, 1.35, true, [], 4);
      } else if (feature.type === 'explosive') {
        this._stroke([xy(0, -1), xy(0.8, -0.45), xy(0.8, 0.5), xy(0, 1), xy(-0.8, 0.5), xy(-0.8, -0.45)], color, 1.35, true, [], 4);
        this._stroke([xy(-.32, -.32), xy(.32, .32)], color, 1.4);
        this._stroke([xy(.32, -.32), xy(-.32, .32)], color, 1.4);
      } else if (feature.type === 'switch') {
        this._stroke([xy(-0.75, 0.6), xy(0.75, 0.6), xy(0.75, 0.9), xy(-0.75, 0.9)], color, 1.1, true);
        this._stroke([xy(0, 0.6), xy(0.5, -0.6), xy(0.85, -0.6)], color, 1.7);
      } else if (feature.type === 'jump') {
        if (staging) this._drawStagingGateway(feature, x, y, z, color);
        else {
          this._line3([[x - 0.3, y - 0.3, z], [x + 0.3, y - 0.3, z], [x + 0.3, y + 0.3, z], [x - 0.3, y + 0.3, z]], color, 1.2, true);
          this._stroke([xy(-0.6, 0.35), xy(0, -0.35), xy(0.6, 0.35)], color, 1.5);
          this._stroke([xy(-0.6, -0.15), xy(0, -0.85), xy(0.6, -0.15)], color, 1.2);
        }
      }
      this.hitShapes.push({
        index: feature.y * this.level.width + feature.x,
        polygon: [xy(-1.1, pickup ? -1.45 : -1.1), xy(1.1, pickup ? -1.45 : -1.1), xy(1.1, pickup ? 1.45 : 1.1), xy(-1.1, pickup ? 1.45 : 1.1)]
      });
      if (feature.link && this.options.connections && !staging) {
        const lx = feature.link.x, ly = feature.link.y;
        const linkedTile = this._tile(ly * this.level.width + lx);
        this._line3([[x, y, z], [lx + 0.5, ly + 0.5, this._surfaceHeight(linkedTile) + 0.02]], '#8e7047', 1, false, [3, 5]);
      }
    }

    _stagingLabel(feature) {
      const fallback = /^staging-(\d+)-(?:entry|exit)$/.exec(feature.id || '');
      const pair = Number.isInteger(feature.stagingPair) && feature.stagingPair > 0 ? feature.stagingPair : fallback ? Number(fallback[1]) + 1 : null;
      return pair == null ? '' : pair <= 26 ? String.fromCharCode(64 + pair) : String(pair);
    }

    _drawStagingGateway(feature, x, y, z, color) {
      const gateway = [[x - 0.28, y, z], [x - 0.28, y, z + 0.45], [x - 0.16, y, z + 0.61], [x + 0.16, y, z + 0.61], [x + 0.28, y, z + 0.45], [x + 0.28, y, z]];
      this._line3(gateway, color, 1.45);
      [-1, 1].forEach(side => this._line3([[x + side * 0.34, y - 0.24, z], [x + side * 0.34, y + 0.24, z]], color, 1.1));
      const dx = (feature.link?.x ?? feature.x + 1) - feature.x, dy = (feature.link?.y ?? feature.y) - feature.y;
      const length = Math.hypot(dx, dy) || 1, forward = [dx / length, dy / length], side = [-forward[1], forward[0]];
      [-0.12, 0.12].forEach(offset => {
        const tip = [x + forward[0] * (offset + 0.08), y + forward[1] * (offset + 0.08), z + 0.02];
        this._line3([[x + forward[0] * (offset - 0.08) + side[0] * 0.12, y + forward[1] * (offset - 0.08) + side[1] * 0.12, z + 0.02], tip,
          [x + forward[0] * (offset - 0.08) - side[0] * 0.12, y + forward[1] * (offset - 0.08) - side[1] * 0.12, z + 0.02]], color, 1.2);
      });
      const label = this._project(x, y, z + 0.82);
      this._label(this._stagingLabel(feature) || '↔', label, color, 10);
      const corners = [...gateway, [x - 0.34, y - 0.24, z], [x + 0.34, y + 0.24, z]].map(point => this._project(...point));
      this.hitShapes.push({ index: feature.y * this.level.width + feature.x, polygon: this._convexHull(corners) });
    }

    _drawEntropy(index, x, y, tile) {
      const entropy = Number(this.traceEntropy.get(index) || 0);
      const ratio = clamp(entropy / 3, 0, 1);
      const hue = 175 - ratio * 145;
      const color = `hsla(${hue},65%,65%,0.65)`;
      const inset = 0.27 - ratio * 0.17;
      this._line3(this._surface(index, inset), color, 1.1, true);
    }
    _drawPath() {
      if (this.path.length < 2) return;
      const points = this.path.filter(index => index >= 0 && index < this.level.tiles.length).map(index => {
        const tile = this._tile(index);
        return [index % this.level.width + 0.5, Math.floor(index / this.level.width) + 0.5, this._surfaceHeight(tile) + 0.07];
      });
      this._line3(points, '#d5e7b2', 1.6, false, [5, 5]);
      [points[0], points[points.length - 1]].forEach(p => {
        if (!p) return;
        const screen = this._project(...p);
        this._stroke([[screen[0] - 3, screen[1]], [screen[0], screen[1] - 3], [screen[0] + 3, screen[1]], [screen[0], screen[1] + 3]], '#d5e7b2', 1.4, true);
      });
    }
    _drawHighlight(index, color, width) {
      if (index < 0 || index >= this.level.tiles.length) return;
      this._line3(this._surface(index, 0.04).map(([x, y, z]) => [x, y, z + 0.025]), color, width, true);
    }
    _drawCompass() {
      const origin = [this.width - 33, this.height - 35];
      const axis = (dx, dy) => [origin[0] + (dx * this.cos - dy * this.sin) * 15, origin[1] + (dx * this.sin + dy * this.cos) * this.yScale * 15];
      this._stroke([origin, axis(0, -1)], '#697c8a', 1);
      this._stroke([origin, axis(1, 0)], '#3b4c59', 1);
      const n = axis(0, -1);
      this._label('N', [n[0], n[1] - 7], '#8396a3', 8);
    }

    _pick(event) {
      const rect = this.canvas.getBoundingClientRect();
      const point = [event.clientX - rect.left, event.clientY - rect.top];
      for (let i = this.hitShapes.length - 1; i >= 0; i--) {
        if (this._pointInPolygon(point, this.hitShapes[i].polygon)) return this.hitShapes[i].index;
      }
      return null;
    }
    _pointInPolygon([x, y], polygon) {
      let inside = false;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const a = polygon[i], b = polygon[j];
        if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
      }
      return inside;
    }
    _convexHull(points) {
      const sorted = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
      const half = list => {
        const result = [];
        list.forEach(p => { while (result.length > 1 && cross(result[result.length - 2], result[result.length - 1], p) <= 0) result.pop(); result.push(p); });
        result.pop();
        return result;
      };
      return half(sorted).concat(half(sorted.slice().reverse()));
    }
  }
  global.ArenaRenderer = ArenaRenderer;
})(window);
