/* Room setup and seat management stay outside the render loop. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const squads = ['Cyan', 'Coral', 'Lime', 'Violet'];
  function create(callbacks) {
    const dialog = $('lan-dialog'), form = $('lan-form'), status = $('lan-status');
    const invite = new URL(location.href).searchParams.get('room');
    let joining = false, busy = false, network = null, phase = null, offline = '';
    let rosterKey;
    const handlers = {
      status(message) { status.textContent = message; },
      update(data) {
        const previous = phase;
        phase = data.phase;
        if (!previous) status.textContent = '';
        const key = JSON.stringify([phase, data.match, data.host, data.players]);
        if (key !== rosterKey) {
          rosterKey = key;
          delete $('lan-leave').dataset.confirm;
          if (phase === 'lobby' && !dialog.open) dialog.showModal();
          if (phase === 'playing' && previous !== phase && dialog.open) dialog.close();
          renderRoom();
        }
        callbacks.update(data);
      },
      offline(message) {
        offline = message;
        status.textContent = message + ' Reconnecting…';
        renderRoom();
        callbacks.connection(false);
      },
      online() {
        offline = '';
        status.textContent = '';
        renderRoom();
        callbacks.connection(true);
      },
      left(reason) {
        rosterKey = null; phase = null; offline = ''; delete $('lan-leave').dataset.confirm;
        dialog.close(); renderRoom(); callbacks.left();
        if (reason) { open().then(() => { status.textContent = reason; }); }
      }
    };
    const direct = window.ArenaRTC?.connect(handlers);
    const lan = window.ArenaRTC?.pages ? null : ArenaLAN.connect(handlers);
    let client = lan || direct;
    function tab(join) {
      joining = join;
      $('lan-create-tab').setAttribute('aria-pressed', String(!join));
      $('lan-join-tab').setAttribute('aria-pressed', String(join));
      $('lan-new').hidden = join; $('lan-join').hidden = !join;
      $('lan-seed').disabled = join; $('lan-code').disabled = !join;
      $('lan-code').required = join;
      $('lan-submit').textContent = join ? 'Join room' : 'Create room';
      modeInfo();
      status.textContent = '';
    }
    function initSettings() {
      const labels = [];
      for (const id of ['players', 'size', 'layout', 'rounds']) {
        const label = $(id).closest('label').cloneNode(true), field = label.querySelector('select');
        label.htmlFor = field.id = 'lan-' + id; field.value = $(id).value;
        labels.push(label);
      }
      $('lan-settings').replaceChildren(...labels);
      $('lan-shared-table').checked = false; $('shared-tip').hidden = true;
      $('lan-seed').value = $('seed').value; $('lan-features').checked = $('features').checked;
    }
    function setInvite() {
      if (!client.code) return;
      const url = new URL(client === direct ? 'xr.html' : $('lan-address').value || '/', location.href);
      url.searchParams.set('room', client.code);
      $('lan-url').value = url.href;
    }
    function modeInfo() {
      const rtc = client === direct;
      const host = client.player ? client.player === 1 : !joining;
      $('link-mode').hidden = !network && !client.player;
      $('link-type').textContent = rtc ? 'WebRTC' : 'LAN';
      $('link-info').textContent = rtc ? host ? 'This device hosts. Keep this tab open and awake.' :
        'Connect to the host device. Same Wi-Fi works best.' : 'Play through this network’s local server.';
      $('join-hint').textContent = rtc ? 'Use the code shown on the host’s screen.' : 'Use the code from the host on this network.';
      $('lan-dialog').querySelector('label[for=lan-url]').textContent = rtc ? 'Invite link' : 'Join on the same Wi-Fi';
      $('lan-fallback').hidden = !rtc || !!client.player;
    }
    async function addresses() {
      network = await client.detect();
      if (!network || client === direct) { $('lan-address').hidden = true; setInvite(); return; }
      const local = /^(localhost|127\..*|\[::1\])$/.test(location.hostname);
      const urls = [...new Set([...(local ? [] : [location.origin + '/']), ...network.urls])];
      $('lan-address').replaceChildren(...urls.map(url => new Option(new URL(url).host, url)));
      $('lan-address').hidden = urls.length < 2;
      setInvite();
    }
    async function open() {
      status.textContent = offline;
      $('lan-leave').textContent = 'Leave room';
      if (!dialog.open) dialog.showModal();
      if (busy) return;
      if (client.player) { renderRoom(); return; }
      $('lan-help').hidden = form.hidden = $('link-mode').hidden = $('lan-fallback').hidden = true;
      status.textContent = 'Checking multiplayer options…';
      // A LAN origin never contacts a cloud service or STUN server.
      client = lan || direct;
      await addresses();
      if (!network && lan && direct && location.protocol !== 'file:') { client = direct; await addresses(); }
      if (client.player) return;
      status.textContent = '';
      $('lan-help').hidden = !!network; form.hidden = !network;
      if (!network && !lan) {
        status.textContent = 'The room service is unavailable. Check your connection and reopen Rooms to try again.';
      } else if (network && client === direct && typeof window.RTCPeerConnection !== 'function') {
        form.hidden = true; $('lan-help').hidden = false;
        status.textContent = 'This browser lacks WebRTC. Try Quest Browser or a browser with WebRTC enabled.';
      } else if (network) {
        initSettings(); tab(joining); $('lan-name').focus();
      }
    }
    function renderRoom() {
      const room = client.room, seated = !!client.player;
      $('lan-title').textContent = seated ? 'Room ' + client.code : 'Multiplayer';
      modeInfo();
      $('lan-room').hidden = !seated;
      $('lan-room-link').hidden = !seated;
      $('lan-room-link').textContent = offline ? 'Reconnecting…' : 'Room ' + client.code;
      $('lan-open')?.setAttribute('aria-pressed', String(seated));
      $('new-match').hidden = seated;
      $('human-panel').setAttribute('aria-label', squads[(client.player || 1) - 1] + ' squad controls');
      document.body.dataset.squad = String(client.player || 1);
      if (!seated) { dialog.querySelector('[data-close]').hidden = false; return; }
      form.hidden = $('lan-help').hidden = true;
      if (!offline && !phase) status.textContent = 'Connecting…';
      const waiting = room?.phase === 'lobby', host = room?.host === client.player;
      dialog.querySelector('[data-close]').hidden = waiting || !room;
      $('lan-invite').hidden = !waiting;
      $('lan-room-code').textContent = client.code;
      $('lan-start').hidden = !room || waiting && !host || room.phase === 'finished' && !host;
      $('lan-start').textContent = waiting ? 'Start match' : room?.phase === 'finished' ? 'Set up rematch' : 'Back to match';
      $('lan-start').disabled = busy || !!offline;
      if (!$('lan-leave').dataset.confirm) {
        $('lan-leave').textContent = client === direct && host ? 'End room' : 'Leave room';
      }
      if (!room) {
        $('lan-seats').replaceChildren(); $('lan-description').textContent = 'Rejoining your squad…';
        $('lan-explain').textContent = ''; return;
      }
      const s = room.settings;
      $('table-notice').hidden = !s.sharedTable;
      $('table-notice').textContent = host ? 'Same physical table · Enter passthrough and place the board for everyone.' :
        'Same physical table · In passthrough, your board will follow the host.';
      $('lan-title').textContent = waiting ? 'Match lobby' : 'Room ' + client.code;
      $('lan-description').textContent = `${$('layout').querySelector('option[value="' + s.layout + '"]').text} · ${s.size} × ${s.size} · ${s.rounds} rounds`;
      $('lan-explain').textContent = waiting ? host ? 'AI takes any open seats when you start.' : 'Waiting for the host to start the match.' :
        room.phase === 'finished' ? host ? 'Return everyone to the lobby to play again.' : 'The host can start a rematch.' : 'AI takes your seat if you leave or lose contact for a minute.';
      if (client === direct && host && !waiting && room.phase === 'playing') $('lan-explain').textContent = 'Ending the room disconnects everyone. Guests can rejoin for up to a minute.';
      const seats = room.players.map(player => {
        const li = document.createElement('li'), team = document.createElement('strong'), name = document.createElement('span'), role = document.createElement('small');
        const squad = squads[player.id - 1];
        team.style.color = 'var(--' + squad.toLowerCase() + ')';
        team.textContent = squad;
        name.textContent = player.ai && waiting ? 'Open seat' : player.name;
        role.textContent = [player.id === room.host && 'Host', player.id === client.player && 'You'].filter(Boolean).join(' · ');
        li.append(team, name, role); return li;
      });
      $('lan-seats').replaceChildren(...seats);
      setInvite();
    }
    async function run(action) {
      if (busy) return;
      busy = true;
      status.textContent = client === direct && !client.player ? (joining ? 'Connecting to the host…' : 'Creating a room…') : '';
      $('lan-join-tab').disabled = $('lan-create-tab').disabled = true;
      $('lan-submit').disabled = $('lan-start').disabled = true;
      try { await action(); if (!offline) status.textContent = ''; }
      catch (error) { status.textContent = error.message; }
      finally { busy = false; $('lan-join-tab').disabled = $('lan-create-tab').disabled = $('lan-submit').disabled = false; $('lan-start').disabled = !!offline; }
    }
    $('lan-shared-table').addEventListener('change', () => {
      $('shared-tip').hidden = !$('lan-shared-table').checked;
    });
    form.addEventListener('submit', e => {
      e.preventDefault();
      const name = $('lan-name').value.trim();
      if (!name) { status.textContent = 'Enter your name.'; return; }
      if (joining) return run(() => client.join(name, $('lan-code').value));
      const value = id => $('lan-' + id).value;
      run(() => client.create(name, { players: +value('players'), size: +value('size'), rounds: +value('rounds'),
        layout: value('layout'), seed: value('seed').trim(), features: $('lan-features').checked, sharedTable: $('lan-shared-table').checked }));
    });
    dialog.addEventListener('close', () => {
      delete $('lan-leave').dataset.confirm;
      if ((phase === 'lobby' || client.player && !client.room) && !dialog.open) { dialog.showModal(); renderRoom(); }
    });
    $('lan-open')?.addEventListener('click', open);
    $('lan-room-link').addEventListener('click', open);
    $('lan-from-setup').addEventListener('click', () => { $('new-dialog').close(); open(); });
    $('lan-create-tab').addEventListener('click', () => tab(false));
    $('lan-join-tab').addEventListener('click', () => tab(true));
    $('lan-address').addEventListener('change', setInvite);
    $('lan-start').addEventListener('click', () => {
      if (phase === 'playing') dialog.close();
      else run(() => phase === 'finished' ? client.rematch() : client.start());
    });
    $('lan-leave').addEventListener('click', () => {
      const end = client === direct && client.player === 1;
      if ((phase === 'playing' || end && client.room?.players.some(p => p.id !== 1 && !p.ai)) && !$('lan-leave').dataset.confirm) {
        $('lan-leave').dataset.confirm = 'true';
        $('lan-leave').textContent = end ? 'End for everyone' : 'Give seat to AI';
        status.textContent = 'Select again to confirm.';
        return;
      }
      client.leave();
    });
    $('lan-copy').addEventListener('click', async () => {
      const field = $('lan-url');
      try { await navigator.clipboard.writeText(field.value); status.textContent = 'Invite link copied.'; }
      catch (_) {
        field.focus(); field.select();
        status.textContent = 'Copy the selected link to invite a friend.';
      }
    });
    async function init() {
      // A saved seat is available before its first remote snapshot. Keep the
      // player in the lobby until that snapshot replaces the solo board.
      client = direct || lan;
      let restoring = client.resume(invite);
      if (!client.player && lan && client !== lan) { client = lan; restoring = lan.resume(invite); }
      if (client.player) {
        renderRoom();
        if (!dialog.open) dialog.showModal();
        if (await restoring) await addresses();
        return;
      }
      if (invite) { joining = true; $('lan-code').value = invite.slice(0, 6).toUpperCase(); await open(); }
    }
    return { get client() { return client; }, init, open };
  }
  window.ArenaLobby = Object.freeze({ create });
})();
