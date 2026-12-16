/* Browser controls and score display for the two arena views. */
(function () {
  'use strict';
  const icons = {
    play: '<path d="M3 15 5 7q.6-3 4-2l3 1 3-1q3.4-1 4 2l2 8c1 5-2 6-4 4l-3-3h-4l-3 3c-2 2-5 1-4-4Z"/><path d="M6.5 10.5h4m-2-2v4m7-1h.3m2-2h.3"/>',
    watch:'<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    lab:'<path d="m3 7 9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 22V12M7.5 4.5l9 5"/>',
    headset:'<path d="M2 9q0-3 3-3h14q3 0 3 3v6q0 3-3 3h-3q-1 0-2-1.5t-2-1.5-2 1.5T8 18H5q-3 0-3-3Z"/><path d="M6 11h2m8 0h2"/>',
    settings:'<path d="M4 7h7m4 0h5M4 17h3m4 0h9"/><circle cx="13" cy="7" r="2.5"/><circle cx="9" cy="17" r="2.5"/>',
    close:'<path d="m6 6 12 12M6 18 18 6"/>',
    help:'<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4.5 2.6Q12 12.4 12 14m0 2.7v.3"/>',
    focus:'<path d="M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5"/><circle cx="12" cy="12" r="4"/>',
    plus:'<path d="M5 12h14M12 5v14"/>', minus:'<path d="M5 12h14"/>',
    rotate:'<path d="M4 11a8 8 0 1 1 2 7M4 4v7h7"/>',
    relay:'<path d="m12 2 6 8-6 8-6-8Zm-6 8h12m-6-8v16M5 15l-3 2 10 5 10-5-3-2"/>',
    move:'<path d="M12 2v20M8 6l4-4 4 4M8 18l4 4 4-4M2 12h20M6 8l-4 4 4 4m12-8 4 4-4 4"/>',
    attack:'<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2"/><path d="M12 1v6m0 10v6M1 12h6m10 0h6"/>',
    hold:'<path d="m8 3-5 5v8l5 5h8l5-5V8l-5-5ZM10 9v6m4-6v6"/>',
    confirm:'<path d="m4 12 5 5L20 6"/>',
    resume:'<path d="m7 4 13 8-13 8Z" fill="currentColor"/>',
    pause:'<path d="M8 5v14M16 5v14" stroke-width="4"/>',
    step:'<path d="m5 5 10 7-10 7Zm14 0v14"/>',
    grid:'<path d="M3 3h18v18H3ZM9 3v18m6-18v18M3 9h18M3 15h18"/>',
    map:'<path d="m2.5 6 6-3 7 3 6-3v15l-6 3-7-3-6 3Zm6-3v15m7-12v15"/>',
    cards:'<path d="M7 4h12v16H7ZM4 7l-2 12 3 .5M13 9v6m-3-3h6"/>',
    log:'<path d="M5 3h14v18H5Zm4 5h6m-6 4h6m-6 4h3"/>',
    bolt:'<path d="m14 2-11 12h8l-1 8 11-13h-8Z"/>',
    compass:'<circle cx="12" cy="12" r="9"/><path d="m16 8-2.5 5.5L8 16l2.5-5.5Z"/>',
    expand:'<path d="M3 9V3h6M3 15v6h6m6-18h6v6m0 6v6h-6"/>',
    shuffle:'<path d="M3 6h2q3 0 7 6t7 6h2m-4 3 4-3-4-3M3 18h2q2 0 4-3m5-6q2-3 5-3h2m-4-3 4 3-4 3"/>'
  };
  const byId = id => document.getElementById(id);
  const art = name => icons[name] ? '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">' + icons[name] + '</svg>' : ArenaIcons.svg(name);
  for (const node of document.querySelectorAll('[data-art]')) node.innerHTML = art(node.dataset.art);
  for (const opener of document.querySelectorAll('[data-open]')) {
    opener.addEventListener('click', () => byId(opener.dataset.open).showModal());
  }
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.querySelector('[data-close]')?.addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
    });
  }
  const score = byId('scoreboard'), names = ['Cyan', 'Coral', 'Lime', 'Violet'];
  const labels = ['crossfire','highground','open'], titles = ['Crossfire','High ground','Open circuit'];
  let scoreKey = '';
  function update(game, player, config, human, localPlayer = 1, players) {
    if (!game) return;
    const alive = game.players.map(p => game.units.filter(u => u.player === p.id && u.alive).length);
    const key = [game.seed, game.arena.width, game.round, game.maxRounds, game.turn, game.status, player, game.players.map(p => p.score), alive, game.relay.controller, game.relay.contested, config.layout, human, localPlayer, JSON.stringify(players)].join('|');
    if (key === scoreKey) return;
    scoreKey = key;
    byId('map-title').textContent = titles[labels.indexOf(config.layout)] || 'Arena';
    byId('map-info').textContent = game.arena.width + ' × ' + game.arena.width;
    byId('relay-state').textContent = game.relay.contested ? 'Contested' : game.relay.controller ? names[game.relay.controller - 1] + ' control' : 'Unclaimed';
    byId('relay-value').textContent = '+' + game.relay.points + (game.relay.points === 1 ? ' pt' : ' pts') + ' / round';
    if (human) {
      byId('xr-round-label').textContent = game.overtimeRound ? 'Overtime' : 'Round';
      byId('xr-round').textContent = String(game.overtimeRound || game.round).padStart(2,'0');
      byId('xr-limit').textContent = String(game.overtimeRound ? game.overtimeLimit : game.maxRounds).padStart(2,'0');
    }
    const slots = game.players.map((p,i) => {
      const name = names[p.id - 1], active = game.status === 'running' && p.id === player;
      const local = human && p.id === localPlayer, seat = players?.find(s => s.id === p.id);
      const label = seat ? name + ' · ' + (seat.ai ? 'AI' : seat.name) : name;
      const item = document.createElement(human ? 'div' : 'button');
      item.className = 'team-slot team-' + name.toLowerCase() + (local ? ' is-local' : '') + (active ? ' is-active' : '') + (!alive[i] ? ' out' : '');
      item.innerHTML = art(name.toLowerCase()) + '<span class="team-name">' + name + (local ? ' <small>You</small>' : '') + '<span class="life-pips" aria-hidden="true">' + [1,2,3].map(n => '<i class="' + (n <= alive[i] ? 'on' : '') + '"></i>').join('') + '</span></span><b>' + p.score + '</b>';
      if (seat) item.title = label;
      item.setAttribute('aria-label', label + (local ? ', you' : '') + ', ' + p.score + (p.score === 1 ? ' point, ' : ' points, ') + alive[i] + (alive[i] === 1 ? ' unit online' : ' units online') + (active ? ', current turn' : ''));
      if (!human) {
        item.title = 'Inspect ' + name + ' squad';
        item.addEventListener('click', () => {
          const list = byId('squads-dialog'); list.showModal();
          byId('squads').querySelectorAll('.squad')[i]?.scrollIntoView({block:'nearest'});
        });
      }
      return item;
    });
    score.replaceChildren(...slots);
  }
  function choice(button, item) {
    if (button.dataset.label === item.label && button.dataset.state === String(item.state || '')) return;
    button.dataset.label = item.label;
    button.dataset.state = item.state || '';
    button.dataset.type = item.type;
    button.setAttribute('aria-label', item.label);
    button.innerHTML = art(item.type);
    if (item.unit) {
      const unit = item.unit, cls = BattleEngine.CLASSES[unit.type];
      const remaining = Math.ceil(100 * unit.hp / unit.maxHp);
      button.innerHTML += '<span class="unit-data"><strong>' + cls.name + '</strong><span class="unit-hp">' + (unit.alive ? unit.hp + ' <small>/ ' + unit.maxHp + ' HP</small>' : 'Offline') + '</span><span class="hp-track"><i style="width:' + remaining + '%"></i></span></span>';
      button.title = cls.name + ' · Move ' + cls.move + ' · Range ' + cls.minRange + '–' + cls.maxRange + (unit.shield ? ' · Shielded' : '') + (unit.overcharge ? ' · Empowered' : '');
      if (unit.shield || unit.overcharge) button.innerHTML += '<span class="buff">' + (unit.shield ? art('shield') : '') + (unit.overcharge ? art('empower') : '') + '</span>';
    } else {
      const skill = BattleEngine.SKILLS[item.type];
      button.innerHTML += '<span>' + skill.name + '</span>';
      button.title = skill.description;
    }
  }
  const menuRoot = byId('unit-menu');
  let menuKey, layoutKey;
  function menu(draft, active, open, matrix, rect, execute) {
    const actor = draft.actor;
    menuRoot.hidden = !active || !actor || draft.mode === 'card';
    if (menuRoot.hidden) return;
    const key = [draft.actorId, open, draft.mode, draft.pending, draft.options?.switches.length, draft.canCommit].join('/');
    const cell = draft.destination || actor;
    const placement = [key, rect.width, rect.height, matrix, draft.game.seed, draft.game.turn, cell.x, cell.y, draft.target?.x, draft.target?.y].join('/');
    if (layoutKey === placement) return;
    layoutKey = placement;
    if (key !== menuKey) {
      const actions = open ? draft.buttons().filter(b => ['human-move','human-attack','human-hold','human-switch','human-confirm'].includes(b.id))
        : [{ id: 'human-actions', label: 'Actions', disabled: draft.pending }];
      menuRoot.replaceChildren(...actions.map(action => {
        const el = document.createElement('button'), id = action.id.slice(6);
        el.innerHTML = art(id === 'actions' || id === 'switch' ? 'settings' : id) + '<span>' + action.label.toLowerCase() + '</span>';
        el.disabled = action.disabled;
        el.setAttribute('aria-label', action.label);
        el.dataset.action = id;
        el.classList.toggle('active', !!action.active);
        el.addEventListener('click', () => execute(action.id));
        return el;
      }));
      menuKey = key;
    }
    const w = menuRoot.offsetWidth, h = menuRoot.offsetHeight, n = draft.game.arena.width;
    function project(p, weight) {
      const x = (p.x + .5) / n - .5, z = (p.y + .5) / n - .5;
      const y = (Math.max(0, draft.game.arena.tiles[p.y * n + p.x].height) + .45) / n;
      const clip = i => matrix[i] * x + matrix[i+4] * y + matrix[i+8] * z + matrix[i+12];
      return { x: (1 + clip(0) / clip(3)) * rect.width / 2, y: (1 - clip(1) / clip(3)) * rect.height / 2, weight };
    }
    // Favor a free corner near the actor. Aiming and orbiting change which
    // side leaves the destination, target and capture zone unobstructed.
    const here = project(cell, 2000), gap = rect.width < 480 ? 16 : 28;
    const important = draft.game.units.filter(u => u.alive).map(u => project(u, 90));
    important.push(here, project(draft.game.relay, 550));
    if (draft.target) important.push(project(draft.target, 1500));
    const x = here.x, y = here.y;
    const options = [
      [x - w - gap, y - h/2], [x + gap, y - h/2],
      [x - w/2, y + gap], [x - w/2, y - h - gap],
      [x - w, y + gap], [x, y + gap], [x - w, y - h - gap], [x, y - h - gap]
    ];
    let best;
    for (const [left, top] of options) {
      const a = Math.max(7, Math.min(rect.width - w - 7, left));
      const b = Math.max(40, Math.min(rect.height - h - 7, top));
      let cost = Math.abs(a - left) + Math.abs(b - top);
      for (const p of important) {
        if (p.x >= a - 12 && p.x <= a + w + 12 && p.y >= b - 12 && p.y <= b + h + 12) cost += p.weight;
      }
      if (a + w > rect.width - 175 && b + h > rect.height - 58) cost += 180;
      if (!best || cost < best.cost) best = { a, b, cost };
    }
    menuRoot.style.left = Math.round(best.a) + 'px';
    menuRoot.style.top = Math.round(best.b) + 'px';
  }
  window.ArenaUI = Object.freeze({ update, choice, art, menu });
})();
