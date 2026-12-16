/* Reversible human turn drafts. The simulation worker owns legality and commits. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ArenaXRHuman = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const NAMES = { pikeman: 'Pike ram', rifleman: 'Rifle rover', bombardier: 'Bomb crawler' };
  const SQUADS = ['Cyan', 'Coral', 'Lime', 'Violet'];
  const CARDS = { repair: 'Repair', shield: 'Shield', empower: 'Empower' };
  const point = unit => ({ x: unit.x, y: unit.y });
  const cellName = cell => `${cell.x + 1},${cell.y + 1}`;
  class Draft {
    constructor(player = 1) { this.player = player; this.multiplayer = false; this.reset(null); }
    reset(game) {
      this.game = game; this.options = null; this.pending = false; this.checkedDecision = null; this.modeBeforeCard = 'unit';
      this.actorId = null; this.destination = null; this.action = 'wait'; this.target = null; this.featureId = null;
      this.skill = null; this.cardId = null; this.mode = 'unit'; this.message = 'Select a machine or play a skill card.';
    }
    get active() { return this.game?.status === 'running' && this.game.activePlayer === this.player; }
    get actor() { return this.game?.units.find(unit => unit.id === this.actorId); }
    get hand() { return this.game?.players.find(player => player.id === this.player)?.hand || []; }
    get canCommit() { return !!(this.active && !this.pending && !this.cardId && this.actor && this.options?.canCommit &&
      (this.action !== 'fire' || this.target) && (this.action !== 'use' || this.featureId) && this.checkedDecision === JSON.stringify(this.decision)); }
    get decision() {
      if (!this.actor) return this.skill ? { skill: { ...this.skill } } : {};
      const decision = { actorId: this.actorId, destination: { ...this.destination }, action: this.action };
      if (this.target) decision.target = { ...this.target };
      if (this.featureId) decision.featureId = this.featureId;
      if (this.skill) decision.skill = { ...this.skill };
      return decision;
    }
    accept(options) { this.options = options; this.pending = false; this.checkedDecision = JSON.stringify(this.decision); }
    selectUnit(id) {
      if (!this.active || this.pending) return false;
      const unit = this.game.units.find(unit => unit.id === id && unit.alive);
      if (!unit) return false;
      if (this.mode === 'card') {
        const card = this.options?.cards.find(card => card.id === this.cardId);
        if (unit.player !== this.player || !card?.targetIds.includes(id)) { this.message = 'That machine cannot receive this card. Choose a highlighted ally.'; return false; }
        this.skill = { cardId: card.id, type: card.type, targetId: id };
        this.cardId = null; this.mode = this.actor ? this.modeBeforeCard : 'unit';
        this.message = `${CARDS[card.type]} queued for ${NAMES[unit.type]}. It resolves before movement.`;
        return true;
      }
      if (this.mode === 'attack' || this.mode === 'use') return this.selectCell(point(unit));
      if (unit.player !== this.player) { this.message = 'You control ' + SQUADS[this.player - 1] + '. Select one of your machines.'; return false; }
      this.actorId = id; this.destination = point(unit); this.action = 'wait'; this.target = null; this.featureId = null; this.mode = 'move';
      this.message = `${NAMES[unit.type]} selected. Choose a move or attack from here.`;
      return true;
    }
    selectCell(cell) {
      if (!this.active || this.pending || !this.actor) return false;
      if (this.mode === 'move') {
        const route = this.options?.routes.find(route => route.x === cell.x && route.y === cell.y);
        if (!route) { this.message = 'Choose a highlighted reachable cell. Occupied cells and blocked routes are unavailable.'; return false; }
        this.destination = point(route); this.action = 'wait'; this.target = null; this.featureId = null;
        this.message = 'Move queued. Choose Attack, or Confirm to move without attacking.'; return true;
      }
      if (this.mode === 'attack') {
        if (!this.options?.attackCells.some(target => target.x === cell.x && target.y === cell.y)) {
          this.target = null; this.checkedDecision = null;
          this.options = { ...this.options, preview: null, canCommit: false };
          this.message = this.actor.type === 'bombardier' ? 'Out of range. Aim 4–10 cells from your move. Shot cleared.' : 'Out of range. Shot cleared. Choose a closer target.';
          return false;
        }
        this.action = 'fire'; this.target = point(cell); this.featureId = null;
        this.message = 'Review the hit, then confirm or aim again.'; return true;
      }
      if (this.mode === 'use') {
        const feature = this.options?.switches.find(feature => feature.x === cell.x && feature.y === cell.y);
        if (!feature) { this.message = 'Choose a highlighted adjacent bridge switch.'; return false; }
        this.action = 'use'; this.featureId = feature.id; this.target = null;
        this.message = 'Bridge switch queued instead of an attack. Confirm to execute.'; return true;
      }
      this.message = 'Select Move or Attack first.'; return false;
    }
    setMode(mode) {
      if (!this.active || this.pending || !this.actor) { this.message = 'Select a ' + SQUADS[this.player - 1] + ' machine first.'; return false; }
      this.cardId = null; this.target = null; this.featureId = null;
      if (mode === 'hold') {
        this.mode = 'unit'; this.action = 'wait'; this.destination = point(this.actor);
        this.message = 'Hold position queued. Confirm to end your activation without moving or attacking.';
      } else {
        this.mode = mode; this.action = mode === 'attack' ? 'fire' : mode === 'use' ? 'use' : 'wait';
        this.message = mode === 'attack' ? 'Aim at a machine or cell. Amber brackets mark clear targets.' : mode === 'use' ? 'Choose an adjacent highlighted bridge switch.' : 'Choose a highlighted reachable cell.';
      }
      return true;
    }
    chooseCard(id) {
      if (!this.active || this.pending) return false;
      if (id === this.cardId || id === this.skill?.cardId) return this.clearCard();
      const card = this.options?.cards.find(card => card.id === id);
      if (!card?.targetIds.length) { this.message = 'No eligible target for that card this turn.'; return false; }
      this.modeBeforeCard = this.mode === 'card' ? this.modeBeforeCard : this.mode;
      this.cardId = id; this.mode = 'card';
      this.message = `Choose a highlighted friendly machine for ${CARDS[card.type]}. One card per turn.`;
      return true;
    }
    clearCard() {
      if (!this.active || this.pending) return false;
      this.cardId = null; this.skill = null; if (this.mode === 'card') this.mode = this.actor ? this.modeBeforeCard : 'unit';
      this.message = 'Card removed from the plan. Nothing has been spent.'; return true;
    }
    get summary() {
      if (!this.active) return this.multiplayer ? 'Waiting for your turn.' : 'Other squads are controlled by AI.';
      const skillTarget = this.game.units.find(unit => unit.id === this.skill?.targetId);
      const parts = this.skill ? [`${CARDS[this.skill.type]} → ${NAMES[skillTarget?.type] || 'ally'} FIRST`] : ['No card'];
      if (!this.actor) return parts.join(' · ') + ' · Select a ' + SQUADS[this.player - 1] + ' machine';
      parts.push(NAMES[this.actor.type], `${this.destination.x === this.actor.x && this.destination.y === this.actor.y ? 'Stay' : 'Move'} (${cellName(this.destination)})`);
      parts.push(this.action === 'fire' ? this.target ? `Aim (${cellName(this.target)})` : 'Choose attack target' : this.action === 'use' ? this.featureId ? 'Use bridge switch' : 'Choose switch' : 'No attack');
      return parts.join(' · ');
    }
    get preview() {
      if (this.pending || this.cardId || this.checkedDecision !== JSON.stringify(this.decision)) return null;
      return this.options?.preview || null;
    }
    machineName(id) {
      const unit = this.game.units.find(u => u.id === id);
      return unit ? SQUADS[unit.player - 1] + ' ' + NAMES[unit.type].toLowerCase() : 'Machine';
    }
    moveInfo(hoverCell) {
      if (!this.actor || this.pending || this.mode !== 'move') return '';
      const hints = this.options?.moveHints || [];
      const at = cell => hints.find(h => h.x === cell?.x && h.y === cell?.y);
      const hint = at(hoverCell) || at(this.destination);
      if (!hint) return '';
      const count = hint.targets.length;
      const parts = [`(${cellName(hint)})`, count === 1 ? this.machineName(hint.targets[0]) + ' in reach' :
        count ? count + ' targets in reach' : 'No clear target'];
      if (hint.pickup) parts.push('+' + CARDS[hint.pickup]);
      if (hint.relay) parts.push(({ hold: 'Hold', capture: 'Capture', contest: 'Contest' })[hint.relay] + ' relay');
      return parts.join(' · ');
    }
    get forecast() {
      const attack = this.preview?.attack;
      if (!attack) return '';
      const lines = attack.hits.map(hit => {
        const push = hit.from.x !== hit.to.x || hit.from.y !== hit.to.y;
        const effect = hit.killed ? ' · KO' : push ? ` · Push → (${cellName(hit.to)})` : hit.shielded ? ' · Shield' : '';
        return `${this.machineName(hit.unitId)} · ${attack.uncertain ? '~' : ''}${hit.damage} DMG · ${hit.beforeHp} → ${hit.afterHp} HP${effect}`;
      });
      if (!lines.length) lines.push(attack.hitTileIndex !== null ? 'Terrain impact · 0 unit DMG' : 'No machine hit · 0 DMG');
      if (attack.destroyed.length) lines.push(attack.destroyed.length + ' terrain tile' + (attack.destroyed.length > 1 ? 's' : '') + ' destroyed');
      return lines.join('\n');
    }
    get radii() {
      const attack = this.preview?.attack;
      if (!attack?.impact.radius) return '';
      const radius = `Blast ${attack.impact.radius} cells`;
      return attack.uncertain ? `${radius} · Scatter up to ${Number(attack.scatterRadius.toFixed(2))}` : radius;
    }
    get warning() {
      const attack = this.preview?.attack;
      if (!attack) return '';
      const warnings = [];
      if (attack.friendlyRiskIds.length) warnings.push(attack.uncertain ? 'FRIENDLY FIRE risk from splash.' : 'FRIENDLY FIRE on your squad.');
      if (attack.intercepted) warnings.push('Shot intercepted by ' + (attack.obstructionKind === 'unit' ? this.machineName(attack.hitUnitId) : attack.obstructionKind) + '.');
      if (attack.uncertain) warnings.push('Approximate arc, shells scatter.');
      return warnings.join(' ');
    }
    get instruction() {
      if (this.pending) return 'Checking legal moves and targets…';
      const incomplete = (this.action === 'fire' && !this.target) || (this.action === 'use' && !this.featureId);
      return (!incomplete && this.options?.error) || this.warning || this.message;
    }
    buttons(context) {
      const actions = [{ id: 'human-move', label: 'MOVE' }, { id: 'human-attack', label: 'ATTACK' }, { id: 'human-hold', label: 'HOLD' }];
      if (this.options?.switches.length) actions.push({ id: 'human-switch', label: 'SWITCH' });
      actions.push({ id: 'human-confirm', label: 'CONFIRM' }, { id: 'human-menu', label: 'MENU' });
      const step = 1.04 / actions.length;
      let controls = actions.map((action, i) => ({ ...action, x: (i - (actions.length - 1) / 2) * step, z: .59, width: step - .018, depth: .085,
        active: action.id === 'human-' + this.mode, disabled: action.id === 'human-confirm' ? !this.canCommit : action.id !== 'human-menu' && (!this.actor || this.pending) }));
      const spatial = this.actor?.alive && context?.anchor?.length === 3 && context.anchor.every(Number.isFinite) &&
        context?.viewer?.length === 3 && context.viewer.every(Number.isFinite) && Number.isFinite(context.scale) && context.scale > 0;
      if (spatial) {
        const scale = context.scale, anchor = context.anchor, dx = context.viewer[0] - anchor[0], dz = context.viewer[2] - anchor[2];
        const distance = Math.hypot(dx, dz), normal = distance > 1e-6 ? [dx / distance, 0, dz / distance] : [0, 0, 1];
        const right = [normal[2], 0, -normal[0]], up = [0, 1, 0];
        const contextual = context.open === false ? [{ id: 'human-actions', label: 'ACTIONS', disabled: this.pending }] : controls.filter(button => button.id !== 'human-menu');
        const columns = Math.min(2, contextual.length), rows = Math.ceil(contextual.length / columns);
        // Physical dimensions remain stable while the battlefield is resized.
        const width = .15 / scale, height = .055 / scale, gap = .012 / scale;
        const totalWidth = columns * width + (columns - 1) * gap, totalHeight = rows * height + (rows - 1) * gap;
        const side = anchor[0] * right[0] + anchor[2] * right[2] > 0 ? -1 : 1;
        const center = anchor.map((v, i) => v + right[i] * side * (totalWidth / 2 + .055 / scale) + normal[i] * .10 / scale + up[i] * (.07 / scale + totalHeight / 2));
        controls = contextual.map((button, i) => {
          const row = Math.floor(i / columns), count = Math.min(columns, contextual.length - row * columns), column = i % columns;
          const buttonWidth = count === 1 && columns === 2 ? totalWidth : width;
          const offsetX = (column - (count - 1) / 2) * (width + gap), offsetY = ((rows - 1) / 2 - row) * (height + gap);
          const buttonCenter = center.map((v, axis) => v + right[axis] * offsetX + up[axis] * offsetY);
          return { ...button, contextual: true, frame: { center: buttonCenter, right: [...right], up: [...up], width: buttonWidth, height },
            ...(i === 0 ? { connector: [[...anchor], center.map((v, axis) => v - right[axis] * side * totalWidth / 2 - up[axis] * totalHeight / 2)] } : {}) };
        });
        controls.push({ id: 'human-menu', label: 'TABLE', x: 0, z: .59, width: .19, depth: .085, disabled: false });
      }
      this.hand.forEach((card, i) => controls.push({ id: 'card:' + card.id, label: CARDS[card.type].toUpperCase(), x: (i - 2) * .208, z: .70, width: .19, depth: .085,
        active: card.id === this.cardId || card.id === this.skill?.cardId, disabled: this.pending || !this.options?.cards.find(option => option.id === card.id)?.targetIds.length }));
      controls.push({ id: 'human-clear-card', label: 'NO CARD', x: .416, z: .70, width: .19, depth: .085, disabled: this.pending || (!this.skill && !this.cardId) });
      return controls;
    }
    view(hoverCell = null) {
      return { active: !!this.active, player: this.player, mode: this.mode, actorId: this.actorId, destination: this.destination, skillTargetId: this.skill?.targetId || null,
        validTargets: this.mode === 'card' ? this.options?.cards.find(card => card.id === this.cardId)?.targetIds || [] : [],
        routes: this.pending ? [] : this.options?.routes || [], moveHints: this.pending ? [] : this.options?.moveHints || [],
        attackCells: this.pending ? [] : this.options?.attackCells || [], attackTargets: this.pending ? [] : this.options?.attackTargets || [],
        switches: this.options?.switches || [], preview: this.preview, hoverCell };
    }
  }
  return Object.freeze({ Draft });
});
