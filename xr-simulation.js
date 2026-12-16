/* Keep generation and AI planning off the headset's animation thread. */
(function (root, factory) {
  'use strict';
  const node = typeof module === 'object' && module.exports;
  if (!node) importScripts('generator.js', 'battle-engine.js?v=tactics-1');
  const api = factory(node ? require('./generator.js') : root.ArenaGenerator, node ? require('./battle-engine.js') : root.BattleEngine);
  if (node) module.exports = api;
  else {
    root.ArenaSimulation = api;
    const receive = api.create(message => root.postMessage(message));
    root.onmessage = event => receive(event.data);
  }
})(typeof self === 'undefined' ? globalThis : self, function (Generator, Battle) {
  'use strict';
  const LAYOUTS = { crossfire: [.34, .46], highground: [.5, .75], open: [.16, .2] };
  function create(send) {
    let game, matchId, humanPlayer = 0;
    return message => {
      const { type, id, settings } = message;
      try {
        if (type === 'new') {
          const density = LAYOUTS[settings.layout];
          if (!density) throw new Error('Unknown arena layout.');
          const human = settings.humanPlayer === undefined ? 0 : settings.humanPlayer;
          if (!Number.isInteger(human) || human < 0 || human > settings.players) throw new Error('Human player must be 0 or an existing squad.');
          const arena = Generator.generate({ players: settings.players, size: settings.size, seed: settings.seed, obstacles: density[0], elevation: density[1], features: settings.features });
          game = Battle.create(arena, { seed: settings.seed + ':battle', maxRounds: settings.rounds });
          matchId = id; humanPlayer = human;
          send({ type: 'ready', id, humanPlayer, protocolVersion: 3, game: Battle.snapshot(game) });
        } else if (type === 'turn' && id === matchId && game) {
          if (game.status === 'finished') { send({ type: 'finished', id }); return; }
          if (message.expectedTurn !== undefined && message.expectedTurn !== game.turn) throw new Error('The turn changed. Review the current plan.');
          if (game.activePlayer === humanPlayer) { send({ type: 'human-turn', id, game: Battle.snapshot(game) }); return; }
          const started = performance.now();
          const event = Battle.nextTurn(game);
          send({ type: 'turn', id, event, planningMs: performance.now() - started });
        } else if ((type === 'preview' || type === 'human') && id === matchId && game) {
          if (message.expectedTurn !== game.turn) throw new Error('The turn changed. Review the current plan.');
          if (!humanPlayer || game.activePlayer !== humanPlayer || game.status !== 'running') throw new Error('Wait for your squad turn.');
          if (type === 'preview') {
            send({ type, id, expectedTurn: game.turn, requestId: message.requestId, options: Battle.humanOptions(game, message.decision) });
          } else {
            if (message.playerId !== humanPlayer) throw new Error('Only the human squad can submit this action.');
            const started = performance.now(), event = Battle.applyPlan(game, message.decision);
            send({ type: 'turn', id, source: 'human', event, planningMs: performance.now() - started });
          }
        }
      } catch (error) {
        if (game && id === matchId && ['human', 'preview', 'turn'].includes(type)) {
          send({ type: 'rejected', id, requestId: message.requestId, expectedTurn: message.expectedTurn,
            message: error.message, game: Battle.snapshot(game) });
        } else send({ type: 'error', id, message: error.message });
      }
    };
  }
  return { create };
});
