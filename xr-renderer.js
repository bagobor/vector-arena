/* Sparse, dependency-free WebGL line renderer shared by desktop and stereo XR. */
(function (root, factory) {
  'use strict';
  const models = typeof module === 'object' && module.exports ? require('./machine-models.js') : root.MachineModels;
  const core = typeof module === 'object' && module.exports ? require('./xr-core.js') : root.ArenaXRCore;
  const Renderer = factory(models, core);
  if (typeof module === 'object' && module.exports) module.exports = Renderer;
  if (root) root.ArenaXRRenderer = Renderer;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Models, Core) {
  'use strict';
  const TEAM = [[.12, 1, .95, 1], [1, .32, .44, 1], [.68, 1, .25, 1], [.76, .49, 1, 1]];
  const INK = [.28, .47, .7, 1], MINT = TEAM[0], WHITE = [.9, .98, 1, 1], AMBER = [1, .7, .14, 1];
  const GRID = [.09, .20, .34, .78], SHADE = [.13, .28, .49, 1], STEEL = [.34, .59, .86, 1];
  const EDGE = [.54, .79, 1, 1], GOLD = [1, .87, .42, 1], HAZARD = [1, .39, .21, 1];
  const REACHABLE = [.26, .78, .74, .62], PICKUP = [.36, 1, .6, 1], RANGE = [1, .65, .32, .46];
  const TAU = Math.PI * 2, clamp = x => Math.max(0, Math.min(1, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const mix = (a, b, t) => [lerp(a[0],b[0],t), lerp(a[1],b[1],t), lerp(a[2],b[2],t), 1];
  const PAINT = TEAM.map(base => ({
    base, edge: mix(base, WHITE, .5), drive: mix(base, GRID, .48), inset: mix(base, GRID, .69)
  }));
  // Each pair of digits is a point on a 4 by 6 grid. Spaces separate pen strokes.
  const glyphs = {
    A:'060210304246 0343', B:'06003041423303 3344453606',
    C:'4130100105163645', D:'06003041453606', E:'40000646 0333', F:'400006 0333',
    G:'41301001051636454323', H:'0006 4046 0343', I:'0040 2026 0646',
    J:'004045361605', K:'0006 4003 1346', L:'000646', M:'0600234046',
    N:'06004640', O:'103041453616050110', P:'06003041423303', Q:'103041453616050110 2446',
    R:'06003041423303 2346', S:'403010010213334445361605', T:'0040 2026', U:'000516364540',
    V:'0003264340', W:'0006234640', X:'0046 4006', Y:'002340 2326', Z:'00400646',
    0:'103041453616050110 0531', 1:'022026 0646', 2:'0110304142040646', 3:'004023334445361605',
    4:'36300444', 5:'400003334445361605', 6:'40100105163645443303', 7:'004016',
    8:'103041423313020110 133344453616050413', 9:'0636454130100102133342',
    '+':'0343 2125', '-':'0343', '~':'04123442', '/':'4006', ':':'2122 2425', '.':'2526',
    '|':'2026', '>':'004306', '<':'400346', '?':'01103041422324 2526',
    ' ': '', ',':'2516', '!':'2024 2526', '(':'30121536', ')':'10323516',
    '%':'4006 0010110100 3545463635', "'":'2021', '=':'0242 0444'
  };
  const strokes = Object.fromEntries(Object.entries(glyphs).map(([letter, paths]) => [
    letter, paths.split(' ').filter(Boolean).map(path => path.match(/../g).map(pair => [+pair[0], +pair[1]]))
  ]));

  class Lines {
    constructor() { this.data = []; }
    line(a, b, color = INK, end = color) { this.data.push(...a, color[0], color[1], color[2], color[3] ?? 1, ...b, end[0], end[1], end[2], end[3] ?? 1); }
    path(points, color, closed = false) { for (let i = 1; i < points.length; i++) this.line(points[i - 1], points[i], color); if (closed && points.length > 2) this.line(points.at(-1), points[0], color); }
    ring(x, y, z, radius, color, count = 12) { this.path(Array.from({length:count}, (_, i) => [x + Math.cos(i / count * TAU) * radius, y, z + Math.sin(i / count * TAU) * radius]), color, true); }
    box(x, y, z, width, height, depth, color, base = color, sides = color) {
      const a = [[x-width/2,y,z-depth/2],[x+width/2,y,z-depth/2],[x+width/2,y,z+depth/2],[x-width/2,y,z+depth/2]];
      const b = a.map(p => [p[0], y+height, p[2]]); this.path(a,base,true);this.path(b,color,true);a.forEach((p,i)=>this.line(p,b[i],sides,color));
    }
    text(value, x, y, z, height, color = WHITE, vertical = false, centered = false, map = null) {
      const label = String(value).toUpperCase().replace(/[·–—]/g, '-').replace(/…/g, '...');
      const unit = height / 6;
      if (centered) x -= (label.length * 6 - 2) * unit / 2;
      for (const letter of label) {
        for (const stroke of strokes[letter] || strokes['?']) {
          const vertices = stroke.map(([u, v]) => {
            const p = vertical ? [x + u * unit, y - v * unit, z] : [x + u * unit, y, z + v * unit];
            return map ? map(p) : p;
          });
          this.path(vertices, color);
        }
        x += height;
      }
    }
    array() { return new Float32Array(this.data); }
  }
  function multiply(a, b) {
    const out = new Float32Array(16);
    for(let col=0;col<4;col++) for(let row=0;row<4;row++) for(let k=0;k<4;k++) out[col*4+row] += a[k*4+row]*b[col*4+k];
    return out;
  }
  const playerColor = (game, id) => TEAM[Math.max(0,game.players.findIndex(player=>player.id===id)) % TEAM.length];
  function floor(game, point) { return Math.max(0,game.arena.tiles[Math.round(point.y)*game.arena.width+Math.round(point.x)]?.height || 0); }
  function point(game, p) { const n=game.arena.width,c=(n-1)/2;return [(p.x-c)/n,(p.z??floor(game,p))/n,(p.y-c)/n]; }

  // Each rail runs from the left to the right of its spawn, viewed from center.
  function deck(lines, game) {
    const n = game.arena.width, s = 1 / n;
    const rail = (edge, u, depth, y) => [[u,y,-depth],[depth,y,u],[-u,y,depth],[-depth,y,-u]][edge];
    const seats = (game.arena.spawns || []).map(spawn => ({
      edge: spawn.y === 1 ? 0 : spawn.x === n - 2 ? 1 : spawn.y === n - 2 ? 2 : 3,
      color: playerColor(game, spawn.player)
    }));
    for (let i = 0; i < 4; i++) {
      const at = (u,d,y) => rail(i,u,d,y), next = (u,d,y) => rail((i+1)%4,u,d,y);
      const team = seats.find(seat => seat.edge === i)?.color || STEEL;
      const cut = .024, levels = [[.502,.001,STEEL],[.507,-.012,INK],[.488,-.034,SHADE]];
      for (const [d,y,c] of levels) {
        lines.line(at(cut-d,d,y), at(d-cut,d,y), c);
        lines.line(at(d-cut,d,y), next(cut-d,d,y), y > 0 ? EDGE : c);
      }
      // Bevels, seam ribs and the three cyan/coral/lime/violet launch markers.
      for (const sign of [-1,1]) {
        lines.path(levels.map(([d,y]) => at(sign * (d-cut),d,y)), STEEL);
        lines.line(at(sign*.388,.508,-.013), at(sign*.478,.508,-.013), EDGE);
        for (let j = 0; j < 3; j++) {
          const u = sign * (.40 + j * .021);
          lines.line(at(u,.507,-.016), at(u+sign*.01,.492,-.029), STEEL);
        }
        lines.path([at(sign*.473,.458,.003),at(sign*.473,.473,.003),at(sign*.458,.473,.003)],EDGE);
      }
      const section = Math.min(.165, 2.4*s);
      for (let j = -1; j <= 1; j++) {
        const u = j * section;
        lines.line(at(u-section*.43,.502,.004), at(u+section*.43,.502,.004), team);
        lines.line(at(u-section*.43,.507,-.007), at(u+section*.43,.507,-.007), team);
        lines.line(at(u-section*.43,.495,-.027), at(u+section*.43,.495,-.027), mix(team, GRID, .4));
      }
      for (let j = 1; j < n; j++) {
        const u = j*s-.5;
        lines.line(at(u,.498,.002),at(u,.498-(j%3 ? .006 : .012),.002),j%3 ? INK : EDGE);
      }
      lines.path([at(-.026,.483,.003),at(0,.472,.003),at(.026,.483,.003)],team);
    }
    // The board has no filled surface. Grid segments stop at holes.
    for (let i = 1; i < n; i++) for (const vertical of [false,true]) {
      let start = -1;
      const plane = (j,k) => vertical ? k*n+j : j*n+k;
      const at = k => vertical ? [i*s-.5,0,k*s-.5] : [k*s-.5,0,i*s-.5];
      for (let k = 0; k <= n; k++) {
        const visible = k < n && game.arena.tiles[plane(i-1,k)].kind !== 'gap' && game.arena.tiles[plane(i,k)].kind !== 'gap';
        if (visible && start < 0) start = k;
        if (!visible && start >= 0) { lines.line(at(start), at(k), GRID); start = -1; }
      }
    }
  }
  function buildTerrain(game) {
    const lines = new Lines(), n=game.arena.width, s=1/n;
    deck(lines,game);
    game.arena.tiles.forEach((tile,i)=>{
      const x=(i%n-(n-1)/2)*s,z=(Math.floor(i/n)-(n-1)/2)*s,h=Math.max(0,tile.height)*s;
      if(tile.kind==='ground') {
        if ((i%n+Math.floor(i/n))%2===0) {
          lines.line([x-.05*s,0,z],[x+.05*s,0,z],INK);
          lines.line([x,0,z-.05*s],[x,0,z+.05*s],INK);
        }
      } else if(tile.kind==='cover') {
        const east=tile.rotation===90;
        lines.box(x,0,z,(east?.85:.22)*s,h,(east?.22:.85)*s,STEEL,SHADE,INK);
        const at=(u,v)=>[x+(east?u:v)*s,h,z+(east?v:u)*s];
        for(const sign of [-1,1])lines.line(at(.23*sign,-.11),at(.3*sign,.11),EDGE);
      } else if(tile.kind==='pillar') {
        lines.box(x,0,z,.56*s,h,.56*s,EDGE,SHADE,SHADE);
        const crown=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([a,b])=>[x+a*.28*s,h-.19*s,z+b*.28*s]);
        lines.path(crown,STEEL,true);
        for(const sign of [-1,1])lines.line([x-.15*s,h,z+sign*.15*s],[x+.15*s,h,z-sign*.15*s],STEEL);
      } else if(tile.kind==='platform') {
        lines.box(x,0,z,s,h,s,STEEL,SHADE,SHADE);
        for(const sign of [-1,1])lines.line([x-.34*s,h,z+sign*.34*s],[x+.34*s,h,z+sign*.34*s],INK);
      }
      else if(tile.kind==='ramp') {
        const rot=(tile.rotation||0)*Math.PI/180, cs=Math.cos(rot),sn=Math.sin(rot);
        const p=(a,b,up)=>[x+(a*cs-b*sn)*s,up*s,z+(a*sn+b*cs)*s];
        lines.path([p(-.5,.5,0),p(.5,.5,0),p(.5,-.5,1),p(-.5,-.5,1)],STEEL,true);
        lines.line(p(-.5,-.5,0),p(-.5,-.5,1),SHADE);lines.line(p(.5,-.5,0),p(.5,-.5,1),SHADE);
        for (const d of [-.17,.17]) lines.path([p(-.25,d+.09,.41-d),p(0,d-.06,.56-d),p(.25,d+.09,.41-d)],EDGE);
      } else if(tile.kind==='bridge') {
        const a=(tile.rotation===90?.5:.3)*s,b=(tile.rotation===90?.3:.5)*s;
        lines.path([[x-a,.005,z-b],[x+a,.005,z-b],[x+a,.005,z+b],[x-a,.005,z+b]],tile.closed?AMBER:MINT,true);
        if(tile.closed){lines.line([x-a,.005,z-b],[x+a,.005,z+b],HAZARD);lines.line([x+a,.005,z-b],[x-a,.005,z+b],HAZARD);}
        else for (const k of [-.5,0,.5]) {
          if(a>b)lines.line([x+a*k,.005,z-b],[x+a*k,.005,z+b],STEEL);
          else lines.line([x-a,.005,z+b*k],[x+a,.005,z+b*k],STEEL);
        }
      } else if(tile.kind==='gap') {
        const r=.45*s;
        const rim=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([a,b])=>[x+a*r,0,z+b*r]);
        lines.path(rim,[.29,.3,.51,1],true);
        const well=rim.map(([u,,v])=>[u,-.25*s,v]);
        lines.path(well,GRID,true);rim.forEach((p,i)=>lines.line(p,well[i],INK,GRID));
      }
    });
    return lines.array();
  }

  function pathPosition(game,path,t) {
    return Core.pathPosition(game,path,t);
  }
  function modelFor(cache,game,unit){const seed=Models.seedFor(game.arena.seed,unit);if(!cache.has(seed))cache.set(seed,Models.create(unit.type,seed));return cache.get(seed);}
  function cellMark(lines,game,cell,color,hint=null){
    const n=game.arena.width,tile=game.arena.tiles[cell.y*n+cell.x];if(!tile)return;
    const at=(dx,dy)=>[(cell.x-(n-1)/2+dx)/n,(Core.surfaceHeight(tile,dx,dy)+.035)/n,(cell.y-(n-1)/2+dy)/n];
    if(color===RANGE){lines.line(at(-.065,0),at(.065,0),color);return;}
    const edge=hint ? .34 : .44, notch=hint ? .11 : .2;
    for(const dx of [-1,1])for(const dy of [-1,1]){
      const a=at(dx*edge,dy*edge);
      lines.line(a,at(dx*(edge-notch),dy*edge),color);lines.line(a,at(dx*edge,dy*(edge-notch)),color);
    }
    if(!hint)return;
    const r=hint.targets?.length ? .18 : .14;
    if(hint.relay)lines.path([at(0,-r),at(r,0),at(0,r),at(-r,0)],GOLD,true);
    if(hint.pickup){lines.line(at(-r,0),at(r,0),PICKUP);lines.line(at(0,-r),at(0,r),PICKUP);}
    if(hint.targets?.length){
      const radius=hint.relay||hint.pickup ? .27 : .14;
      lines.path(Array.from({length:8},(_,i)=>at(Math.cos(i*TAU/8)*radius,Math.sin(i*TAU/8)*radius)),AMBER,true);
      for(const sign of [-1,1]){
        lines.line(at(sign*radius,0),at(sign*(radius+.09),0),AMBER);
        lines.line(at(0,sign*radius),at(0,sign*(radius+.09)),AMBER);
      }
    }
  }
  function tacticalLabel(lines,scene,cell,text,color,lift=1.04){
    const game=scene.game,s=1/game.arena.width,origin=point(game,{...cell,z:floor(game,cell)+lift});
    // Use the same tabletop axes for both eyes and all labels, including steep views.
    const [x,y,z]=scene.viewerLocal||[0,1,scene.desktop?-1:1],horizontal=Math.hypot(x,z);
    const right=horizontal>1e-5?[z/horizontal,0,-x/horizontal]:[scene.desktop?-1:1,0,0];
    const length=Math.hypot(horizontal,y)||1,up=[right[2]*y/length,horizontal/length,-right[0]*y/length];
    const at=([u,v])=>origin.map((a,i)=>a+right[i]*u+up[i]*v);
    const height=Math.max(.31*s,.015);
    lines.text(text,0,height*1.6,0,height,color,true,true,at);
  }
  function pushArrow(lines,game,from,to){
    const dx=to.x-from.x,dy=to.y-from.y,d=Math.hypot(dx,dy);if(!d)return;
    const at=(t,side=0)=>point(game,{x:from.x+t*dx-side*dy/d,y:from.y+t*dy+side*dx/d,z:lerp(floor(game,from),floor(game,to),t)+.14});
    lines.line(at(.31),at(.87),WHITE);
    lines.path([at(.65,-.16),at(.87),at(.65,.16)],WHITE);
    lines.ring(...at(1),.11/game.arena.width,WHITE,4);
  }
  function attackForecast(lines,scene,attack,destination){
    const game=scene.game,s=1/game.arena.width,impact=attack.impact,aim=attack.intendedTarget;
    if(impact?.radius>0)lines.ring(...point(game,impact),impact.radius*s,GOLD,40);
    if(aim&&attack.attackType==='bombard'&&attack.scatterRadius>0){
      const [x,y,z]=point(game,aim),r=attack.scatterRadius*s;
      const at=i=>[x+Math.cos(i*TAU/32)*r,y,z+Math.sin(i*TAU/32)*r];
      for(let i=0;i<32;i+=2)lines.line(at(i),at(i+1),TEAM[3]);
    }
    const hits=attack.hits||[],risks=new Set(attack.friendlyRiskIds||[]);
    for(const hit of hits){
      if(hit.friendly)risks.add(hit.unitId);
      if(hit.to)pushArrow(lines,game,hit.from,hit.to);
      tacticalLabel(lines,scene,hit.from,(attack.uncertain?'~':'-')+hit.damage,hit.friendly?TEAM[1]:GOLD);
    }
    for(const unit of game.units)if(unit.alive&&risks.has(unit.id)){
      const cell=unit.id===scene.human.actorId&&destination?destination:unit;
      cellMark(lines,game,cell,TEAM[1]);
      if(!hits.some(hit=>hit.unitId===unit.id))tacticalLabel(lines,scene,cell,'!',TEAM[1]);
    }
    if(attack.intercepted&&attack.blocked){
      cellMark(lines,game,attack.blocked,HAZARD);
      if(attack.obstructionKind!=='unit')tacticalLabel(lines,scene,attack.blocked,'BLOCKED',HAZARD,.25);
    }
  }
  function buildHuman(lines,scene,cache){
    const human=scene.human,game=scene.game;if(!human?.active||!game)return;
    const n=game.arena.width,s=1/n,actor=game.units.find(unit=>unit.id===human.actorId&&unit.alive);
    const routes=human.routes||[],attackCells=human.attackCells||[],validTargets=new Set(human.validTargets||[]);
    if(human.mode==='move'||human.mode==='attack'){
      let targets=human.attackTargets||[];
      if(human.mode==='move'){
        const hints=human.moveHints||routes;
        for(const hint of hints)cellMark(lines,game,hint,REACHABLE,hint);
        const hover=human.hoverCell;
        if(hover)targets=hints.find(hint=>hint.x===hover.x&&hint.y===hover.y)?.targets??targets;
      }else for(const cell of attackCells)cellMark(lines,game,cell,RANGE);
      for(const unit of game.units)if(unit.alive&&targets.includes(unit.id))cellMark(lines,game,unit,AMBER);
    }
    if(human.mode==='use')for(const feature of human.switches||[]){
      cellMark(lines,game,feature,AMBER);
      tacticalLabel(lines,scene,feature,'USE',AMBER,.6);
    }
    for(const unit of game.units)if(unit.alive&&unit.player===(human.player??game.activePlayer)){
      const a=point(game,unit);
      if(validTargets.has(unit.id)||unit.id===human.skillTargetId){
        const h=a[1]+1.15*s;lines.path([[a[0]-.25*s,h,a[2]],[a[0],h+.25*s,a[2]],[a[0]+.25*s,h,a[2]],[a[0],h-.25*s,a[2]]],unit.id===human.skillTargetId?WHITE:AMBER,true);
      }
    }
    const preview=human.preview,route=preview?.route||routes.find(item=>item.x===human.destination?.x&&item.y===human.destination?.y);
    if(route?.path?.length>1){
      for(let i=1;i<route.path.length;i++){
        const a=route.path[i-1],b=route.path[i],segments=b.jump?8:1;
        const points=Array.from({length:segments+1},(_,j)=>{const t=j/segments;return point(game,{x:lerp(a.x,b.x,t),y:lerp(a.y,b.y,t),z:lerp(a.z??floor(game,a),b.z??floor(game,b),t)+.06+(b.jump?Math.sin(t*Math.PI)*.85:0)});});
        lines.path(points,MINT);
      }
    }
    const destination=preview?.destination||human.destination;
    const attack=preview?.attack?.expected===true?preview.attack:null;
    if(actor&&destination){
      cellMark(lines,game,destination,WHITE);
      if(destination.x!==actor.x||destination.y!==actor.y){
        const a=point(game,destination),aim=attack?.intendedTarget||attack?.melee?.to||attack?.shot?.to;
        const last=route?.path?.at(-2)||actor,heading=aim?Math.atan2(aim.y-destination.y,aim.x-destination.x):Math.atan2(destination.y-last.y,destination.x-last.x);
        const cs=Math.cos(heading),sn=Math.sin(heading),model=modelFor(cache,game,actor);
        const transform=q=>[a[0]+(q[0]*cs-q[1]*sn)*s,a[1]+(q[2]+.035)*s,a[2]+(q[0]*sn+q[1]*cs)*s];
        for(const line of model.lines)lines.path(line.points.map(transform),[.48,1,.93,.58],line.closed);
      }
    }
    if(attack){
      const path=attack.shot||attack.melee;
      if(path){
        const steps=attack.attackType==='bombard'?24:8;
        const sample=t=>point(game,{x:lerp(path.from.x,path.to.x,t),y:lerp(path.from.y,path.to.y,t),z:lerp(path.from.z,path.to.z,t)+4*(path.arcHeight||0)*t*(1-t)});
        for(let i=0;i<steps;i+=2)lines.line(sample(i/steps),sample((i+1)/steps),AMBER);
      }
      const aim=attack.intendedTarget||path?.to;
      if(aim){
        const a=point(game,aim),r=.35*s;
        for(const sign of [-1,1]){lines.line([a[0]+sign*.12*s,a[1],a[2]],[a[0]+sign*r,a[1],a[2]],WHITE);lines.line([a[0],a[1],a[2]+sign*.12*s],[a[0],a[1],a[2]+sign*r],WHITE);}
      }
      attackForecast(lines,scene,attack,destination);
    }
    if(human.hoverCell){
      const cell=human.hoverCell,allowed=human.mode==='move'?routes.some(r=>r.x===cell.x&&r.y===cell.y):human.mode==='attack'?attackCells.some(c=>c.x===cell.x&&c.y===cell.y):human.mode==='use'?(human.switches||[]).some(f=>f.x===cell.x&&f.y===cell.y):false;
      cellMark(lines,game,cell,allowed?WHITE:[1,.4,.4,.8]);
    }
  }
  function relayBeacon(lines,game,progress) {
    const relay=game.relay,s=1/game.arena.width,center=point(game,relay);
    const owner=relay.controller?playerColor(game,relay.controller):AMBER;
    const signal=relay.contested?HAZARD:owner;
    const at=(x,y,z)=>[center[0]+x*s,center[1]+y*s,center[2]+z*s];
    const around=(r,h,a)=>at(Math.cos(a)*r,h,Math.sin(a)*r);
    for (const [dx,dz] of [[-1,0],[1,0],[0,-1],[0,1]]) {
      const p={x:relay.x+dx,y:relay.y+dz};
      const tile=game.arena.tiles[p.y*game.arena.width+p.x];
      if(!tile?.walkable||tile.closed)continue;
      const c=point(game,p);
      const corner=(u,v)=>[c[0]+(dx*u-dz*v)*s,c[1]+.04*s,c[2]+(dz*u+dx*v)*s];
      lines.path([corner(-.15,-.26),corner(.18,-.26),corner(.35,0),corner(.18,.26),corner(-.15,.26)],mix(signal,SHADE,.32));
    }
    lines.ring(...at(0,.025,0),.56*s,signal,12);
    lines.ring(...at(0,.12,0),.39*s,GOLD,8);
    const occupied=game.units.some(u=>u.alive&&u.x===relay.x&&u.y===relay.y);
    const lift=(occupied?1.05:0)+.09*Math.sin(progress*Math.PI);
    const bottom=at(0,.34+lift,0),top=at(0,1.68+lift,0);
    lines.line(at(0,.13,0),bottom,signal,GOLD);
    const waist=Array.from({length:5},(_,i)=>around(.39,1.12+lift,TAU*(i+progress)/5));
    lines.path(waist,GOLD,true);
    waist.forEach((p,i)=>{
      lines.line(bottom,p,AMBER,i%2?GOLD:AMBER);
      lines.line(p,top,i%2?AMBER:GOLD,WHITE);
    });
    lines.line(at(0,.68+lift,0),at(0,1.39+lift,0),AMBER,WHITE);
    // The four broken arcs leave a clear outline around the crystal.
    for(let i=0;i<4;i++){
      const a=TAU*(i+progress)/4;
      const hue=relay.contested&&i%2?TEAM[relay.occupants[i%relay.occupants.length]-1]||AMBER:signal;
      lines.path([around(.67,.21,a),around(.67,.21,a+.39),around(.67,.21,a+.78)],hue);
      lines.line(around(.58,.025,a),around(.66,.21,a),hue);
    }
  }
  function device(lines,game,feature) {
    const [x,y,z]=point(game,feature),s=1/game.arena.width;
    const a=(u,h,v=0)=>[x+u*s,y+h*s,z+v*s];
    const glyph=(points,color,closed=false)=>lines.path(points.map(([u,h])=>a(u,h,-h*.34)),color,closed);
    if(feature.type==='jump'){
      const link=feature.role==='staging',c=link?TEAM[3]:MINT;
      lines.ring(...a(0,.035),.39*s,c,8);
      lines.ring(...a(0,.16),.28*s,mix(c,INK,.4),8);
      if(link)lines.text(String(feature.stagingPair),x,y+.62*s,z,.31*s,WHITE,true,true);
      else glyph([[-.19,.3],[0,.54],[.19,.3]],c);
      return;
    }
    const c=feature.type==='repair'?TEAM[2]:feature.type==='overcharge'?TEAM[3]:feature.type==='shield'?MINT:feature.type==='switch'?EDGE:HAZARD;
    lines.ring(...a(0,.04),.27*s,mix(c,INK,.4),6);
    if(feature.type==='repair'){
      glyph([[-.21,.42],[.21,.42]],c);glyph([[0,.19],[0,.65]],c);
    } else if(feature.type==='shield'){
      glyph([[-.21,.62],[0,.69],[.21,.62],[.18,.36],[0,.2],[-.18,.36]],c,true);
      glyph([[0,.59],[0,.35]],WHITE);
    } else if(feature.type==='overcharge'){
      glyph([[.1,.78],[-.2,.42],[.08,.42],[-.13,.12]],c);
    } else if(feature.type==='switch'){
      lines.line(a(-.09,.04),a(.12,.49),EDGE);
      lines.box(...a(.12,.46),.17*s,.13*s,.17*s,MINT);
    } else {
      lines.box(...a(0,.08),.4*s,.43*s,.4*s,c,INK,HAZARD);
      lines.line(a(-.2,.51,-.2),a(.2,.51,.2),WHITE);
      lines.line(a(.2,.51,-.2),a(-.2,.51,.2),WHITE);
    }
  }
  function machine(lines,scene,unit,cache) {
    const game=scene.game,event=scene.event,p=clamp(scene.progress||0),s=1/game.arena.width;
    const position=Core.machinePose(game,event,p,unit),active=event?.actorId===unit.id;
    const selected=unit.id===scene.selectedId||unit.id===scene.hoverId||(scene.human?.active&&unit.id===scene.human.actorId);
    const [x,y,z]=point(game,position),paint=PAINT[(unit.player-1)%TEAM.length];
    const cs=Math.cos(position.heading),sn=Math.sin(position.heading);
    const at=(u,h,v)=>[x+u*s,y+h*s,z+v*s],transform=q=>at(q[0]*cs-q[1]*sn,q[2]+.025,q[0]*sn+q[1]*cs);
    let model=modelFor(cache,game,unit);
    if(active&&event.melee&&p>=.55&&p<.9){
      const thrust=Math.sin(clamp((p-.55)/.35)*Math.PI),target=event.melee.to;
      model=Models.pose(model,{ramExtension:(Math.hypot(target.x-position.x,target.y-position.y)-model.weapon.muzzle[0])*thrust,ramLift:(target.z-position.z-model.weapon.muzzle[2])*thrust});
    }else if(active&&event.shot&&p>=.55&&p<.66)model=Models.pose(model,{recoil:.115*Math.sin((p-.55)/.11*Math.PI)});
    for(const line of model.lines){
      let color=paint.base;
      if(line.group==='drive'||line.group==='wheel'||line.group==='stabilizer')color=paint.drive;
      else if(line.group==='tread'||line.width<=1.05)color=paint.inset;
      else if(line.group==='detail'||line.group==='ram'||line.group==='weapon')color=line.closed?paint.edge:paint.base;
      lines.path(line.points.map(transform),color,line.closed);
    }
    // A short luminous strip marks the front of the chassis on every role.
    const nose=unit.type==='pikeman'?.33:.27;
    lines.line(transform([nose,-.15,.22]),transform([nose,.15,.22]),paint.edge);
    const h=model.height+.24,health=clamp(unit.hp/unit.maxHp);
    const hpColor=health<=.25?HAZARD:paint.base;
    for (let j=0;j<4;j++) {
      const u=-.35+j*.18,amount=clamp(health*4-j);
      if(amount<1)lines.line(at(u+.15*amount,h,0),at(u+.15,h,0),INK);
      if(amount>0)lines.line(at(u,h,0),at(u+.15*amount,h,0),hpColor);
    }
    if(active||selected){
      const spin=active?p*Math.PI:0;
      const r=.61+(active?.06*Math.sin(p*TAU):0);
      for(let i=0;i<4;i++){
        const a=TAU*i/4+spin,around=t=>at(r*Math.cos(t),.06,r*Math.sin(t));
        lines.path([around(a),around(a+.39),around(a+.78)],WHITE);
        lines.line(around(a),at(r*Math.cos(a),.22,r*Math.sin(a)),paint.base);
      }
      lines.path([at(-.15,h+.3,0),at(0,h+.16,0),at(.15,h+.3,0)],active?AMBER:paint.edge);
    }else if(scene.human?.active&&unit.player===(scene.human.player??game.activePlayer)) {
      lines.ring(x,y+.018*s,z,.47*s,paint.drive,6);
    }
    if(unit.shield){
      lines.ring(x,y+.26*s,z,.54*s,MINT,8);
      lines.ring(x,y+.69*s,z,.31*s,MINT,8);
    }
    if(unit.overcharge)lines.path([at(-.1,h+.1,0),at(.03,h+.28,0),at(-.03,h+.28,0),at(.1,h+.44,0)],AMBER);
  }
  function buildDynamic(scene, cache = new Map()) {
    const lines=new Lines(),game=scene.game;if(!game)return lines.array();
    const n=game.arena.width,s=1/n,event=scene.event,p=clamp(scene.progress||0),color=event?playerColor(game,event.player):MINT;
    relayBeacon(lines,game,event?p:0);
    for(const feature of game.features||[])if(feature.active)device(lines,game,feature);
    for(const unit of game.units)if(unit.alive)machine(lines,scene,unit,cache);
    if(event&&p>=.55&&p<.8&&event.shot){
      const shot=event.shot,t=(p-.55)/.25;
      const sample=u=>point(game,{x:lerp(shot.from.x,shot.to.x,u),y:lerp(shot.from.y,shot.to.y,u),z:lerp(shot.from.z,shot.to.z,u)+4*shot.arcHeight*u*(1-u)});
      const rifle=shot.kind==='rifle',head=sample(t),tail=sample(Math.max(0,t-.38));
      if(rifle)lines.line(sample(0),tail,INK,color);
      for(let i=0;i<8;i++){
        const u=t-.38+i*.0475;
        if(u+.0475<=0)continue;
        lines.line(sample(Math.max(0,u)),sample(u+.0475),[...color.slice(0,3),.18+i*.1],i===7?WHITE:color);
      }
      lines.ring(...head,(rifle?.085:.15)*s,WHITE,6);
      lines.line([head[0],head[1]-.13*s,head[2]],[head[0],head[1]+.13*s,head[2]],rifle?WHITE:GOLD);
    }
    if(event&&p>=.8&&event.impact){
      const t=clamp((p-.8)/.2),a=point(game,event.impact),radius=Math.max(.35,event.impact.radius||.3)*(0.25+.75*t)*s;
      const c=[color[0],color[1],color[2],1-t*.85];lines.ring(a[0],a[1]+.008,a[2],radius,c,12);
      const flash=[1,.84,.38,1-t];
      lines.ring(a[0],a[1]+.01,a[2],radius*.64,flash,10);
      for(let i=0;i<9;i++){
        const angle=i/9*TAU,d=(.55+t)*(1+i%3*.2)*radius;
        const spark=u=>[a[0]+Math.cos(angle)*d*u,a[1]+Math.sin(t*Math.PI)*(.4+i%3*.35)*s*u,a[2]+Math.sin(angle)*d*u];
        lines.line(spark(.42),spark(1),flash,c);
      }
      for(const hit of (event.hits||[]).slice(0,6)){
        const u=game.units.find(u=>u.id===hit.unitId);
        if(u)tacticalLabel(lines,scene,u,'-'+hit.damage,AMBER,1.04+t*.3);
      }
    }
    if(event?.skill&&p<.2){const target=game.units.find(u=>u.id===event.skill.targetId);if(target){const a=point(game,target);lines.ring(a[0],a[1]+.03,a[2],(.3+p*2)*s,AMBER,8);}}
    buildHuman(lines,scene,cache);
    appendInterface(lines,scene);
    return lines.array();
  }
  function appendInterface(lines,scene){
    for(const button of scene.buttons||[]){
      const frame=Core.buttonFrame(button);if(!frame)continue;
      const accent=Array.isArray(button.color)?button.color:
        button.id==='human-attack'?TEAM[1]:button.id==='human-confirm'?GOLD:
        button.id?.includes('repair')?TEAM[2]:button.id?.includes('empower')?TEAM[3]:MINT;
      const c=button.disabled?[.24,.3,.34,1]:button.id===scene.hoverId||button.active?accent:Array.isArray(button.color)?button.color:INK;
      const at=(x,y,offset=0)=>frame.center.map((v,i)=>v+frame.right[i]*x+frame.up[i]*y+frame.normal[i]*offset);
      lines.path([at(-frame.width/2,-frame.height/2),at(frame.width/2,-frame.height/2),at(frame.width/2,frame.height/2),at(-frame.width/2,frame.height/2)],c,true);
      const lit=!button.disabled && (button.id===scene.hoverId||button.active);
      if (lit || (!button.disabled && button.contextual)) {
        const x = frame.width/2, y = frame.height/2, notch = Math.min(x*.3, y*.45);
        for (const sign of [-1,1]) {
          lines.path([at(sign*(x-notch),y),at(sign*x,y),at(sign*x,y-notch)], accent);
          if (lit) lines.path([at(sign*(x-notch),-y),at(sign*x,-y),at(sign*x,-y+notch)], accent);
        }
      }
      const h=Math.min(button.contextual?frame.height*.4:.023,frame.width*.86/Math.max(1,String(button.label).length));
      lines.text(button.label,0,h/2,0,h,button.disabled?c:lit?accent:WHITE,true,true,q=>at(q[0],q[1],.0008));
      if(button.connector?.length===2&&button.connector.every(p=>p?.length===3&&p.every(Number.isFinite)))lines.line(button.connector[0],button.connector[1],MINT);
    }
    if(scene.desktop)return;
    const status=(scene.statusLines||[]).slice(0,5);
    const face=p=>Core.railPoint(p,scene.railTurns);
    lines.line(face([-.5,.035,-.58]),face([.5,.035,-.58]),INK);
    status.forEach((label,i)=>{
      const text=String(label).slice(0,62),height=Math.min(i===0?.028:.021,.94/Math.max(1,text.length));
      lines.text(text,-.47,.36-i*.037,-.58,height,i===0?MINT:WHITE,true,false,scene.railTurns?face:null);
    });
  }
  function buildInterface(scene){
    const lines=new Lines();appendInterface(lines,scene);return lines.array();
  }
  function finitePoint(point){return point?.length===3&&Array.from(point).every(Number.isFinite);}
  function placementPolygon(value){
    if(!Array.isArray(value))return [];
    const polygon=value.slice(0,128);
    return polygon.length>=3&&polygon.every(finitePoint)?polygon:[];
  }
  function appendMarks(lines,placement,panel){
    const a=finitePoint(placement.markA)?placement.markA:null;
    const hover=finitePoint(placement.markHover)?placement.markHover:null;
    if(!a&&!hover)return;
    const basis=panel?.matrix, width=basis?Math.hypot(basis[0],basis[2]):0;
    const right=Number.isFinite(width)&&width>.001?[basis[0]/width,0,basis[2]/width]:[1,0,0];
    function mark([x,y,z],label,color){
      lines.ring(x,y,z,.018,color,12);
      lines.line([x-.026,y,z],[x+.026,y,z],color);
      lines.line([x,y,z-.026],[x,y,z+.026],color);
      lines.text(label,0,.045,0,.024,color,true,true,([u,v])=>[x+right[0]*u,y+v,z+right[2]*u]);
    }
    if(a)mark(a,'A',MINT);
    if(hover)mark(hover,a?'B':'A',a?GOLD:MINT);
    if(a&&hover)lines.line(a,hover,MINT,GOLD);
  }
  function appendPlacement(lines,placement,panel){
    if(!placement)return;
    appendMarks(lines,placement,panel);
    for(const candidate of (placement.candidates||[]).slice(0,16)){
      const polygon=placementPolygon(candidate.worldPolygon);if(!polygon.length)continue;
      const hovered=placement.hover?.candidate?.id===candidate.id,c=hovered?MINT:[.32,.63,.67,.85];
      lines.path(polygon,c,true);
      if(candidate.label){
        const center=polygon.reduce((sum,p)=>sum.map((v,i)=>v+p[i]/polygon.length),[0,0,0]);
        const label=String(candidate.label).replace(/[^\x20-\x7e]/g,'').slice(0,18);
        lines.text(label,center[0],center[1]+.025,center[2],.014,c,true,true);
      }
    }
    const hover=placement.hover;if(!hover)return;
    const footprint=placementPolygon(hover.footprint),c=hover.valid?MINT:AMBER;
    if(footprint.length)lines.path(footprint,c,true);
    if(finitePoint(hover.position)){
      const center=hover.position,axis=footprint.length?Core.normalize(footprint[1].map((v,i)=>v-footprint[0][i])):[1,0,0];
      const other=footprint.length?Core.normalize(footprint.at(-1).map((v,i)=>v-footprint[0][i])):[0,0,1];
      for(const basis of [axis,other])for(const sign of [-1,1])lines.line(center.map((v,i)=>v+basis[i]*.008*sign),center.map((v,i)=>v+basis[i]*.027*sign),c);
    }
  }
  function appendWorldPanel(lines,panel,hoverId){
    if(!panel?.matrix||panel.matrix.length!==16||!Array.from(panel.matrix).every(Number.isFinite))return;
    const geometry=buildInterface({...panel,hoverId:panel.hoverId??hoverId});
    for(let i=0;i<geometry.length;i+=7){
      const position=Core.transform(panel.matrix,[geometry[i],geometry[i+1],geometry[i+2]]);
      lines.data.push(...position,geometry[i+3],geometry[i+4],geometry[i+5],geometry[i+6]);
    }
  }
  function buildWorld(scene){
    const lines=new Lines();
    appendPlacement(lines,scene.placement,scene.worldPanel);
    appendWorldPanel(lines,scene.worldPanel,scene.hoverId);
    for(const ray of scene.rays||[]){if(ray.origin&&ray.end){lines.line(ray.origin,ray.end,ray.color||MINT);const p=ray.end;lines.line([p[0]-.003,p[1],p[2]],[p[0]+.003,p[1],p[2]],WHITE);lines.line([p[0],p[1]-.003,p[2]],[p[0],p[1]+.003,p[2]],WHITE);}}
    for(const hand of scene.hands||[])for(const [a,b] of hand.links||[])if(hand.points[a]&&hand.points[b])lines.line(hand.points[a],hand.points[b],[.6,.83,.85,.7]);
    const manipulation=scene.manipulation;
    if(manipulation&&(manipulation.active||manipulation.blocked||manipulation.phase)&&manipulation.points?.length){
      const points=manipulation.points.filter(p=>p?.length===3&&p.every(Number.isFinite)).slice(0,2),c=manipulation.blocked?AMBER:MINT;
      if(points.length===2)lines.line(points[0],points[1],c);
      for(const p of points)lines.ring(p[0],p[1],p[2],.018,c,8);
      if(manipulation.label&&points.length){const center=points.length===2?points[0].map((v,i)=>(v+points[1][i])/2):points[0];lines.text(String(manipulation.label).slice(0,24),center[0],center[1]+.045,center[2],.012,c,true,true);}
    }
    return lines.array();
  }
  function shader(gl,type,source){const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)){const log=gl.getShaderInfoLog(s);gl.deleteShader(s);throw new Error('WebGL shader could not compile: '+log);}return s;}
  // Expand each endpoint pair into a narrow strip in the current eye's pixels.
  // Keep the falloff local to the stroke, including on transparent passthrough.
  const STROKE_VERTEX = `
    attribute vec2 corner;
    attribute vec3 startPoint, endPoint;
    attribute vec4 startColor, endColor;
    uniform mat4 matrix;
    uniform vec2 viewport;
    uniform float pixelRatio;
    varying mediump vec3 segment;
    varying lowp vec4 ink;
    varying mediump vec2 profile;
    bool clipPlane(float a, float b, inout vec2 range) {
      if (a < 0.0 && b < 0.0) return false;
      if (a < 0.0) range.x = max(range.x, a / (a - b));
      if (b < 0.0) range.y = min(range.y, a / (a - b));
      return range.x <= range.y;
    }
    void main() {
      vec4 a = matrix * vec4(startPoint, 1.0);
      vec4 b = matrix * vec4(endPoint, 1.0);
      // Clip before division. Leaning through a table can put either endpoint
      // behind the eye. A small guard band keeps edge halos in the viewport.
      vec2 range = vec2(0.0, 1.0);
      vec2 guard = 1.0 + 20.0 * pixelRatio / viewport;
      if (!clipPlane(a.w + a.z, b.w + b.z, range) ||
          !clipPlane(a.w * guard.x + a.x, b.w * guard.x + b.x, range) ||
          !clipPlane(a.w * guard.x - a.x, b.w * guard.x - b.x, range) ||
          !clipPlane(a.w * guard.y + a.y, b.w * guard.y + b.y, range) ||
          !clipPlane(a.w * guard.y - a.y, b.w * guard.y - b.y, range)) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
      }
      vec4 p = mix(a, b, range.x), q = mix(a, b, range.y);
      vec3 start = p.xyz / max(p.w, 0.0001);
      vec3 end = q.xyz / max(q.w, 0.0001);
      vec2 delta = (end.xy - start.xy) * viewport * 0.5;
      float span = length(delta);
      vec2 axis = span > 0.0001 ? delta / span : vec2(1.0, 0.0);
      vec2 normal = vec2(-axis.y, axis.x);
      vec3 paint = max(startColor.rgb, endColor.rgb);
      float high = max(paint.r, max(paint.g, paint.b));
      float low = min(paint.r, min(paint.g, paint.b));
      float lit = smoothstep(0.45, 1.0, high);
      float fine = smoothstep(0.73, 0.88, low);
      // Keep fine lettering, mechanical detail and the floor grid distinct.
      float detail = smoothstep(2.0, 14.0, span / pixelRatio);
      float radius = mix(0.39 + lit * (0.22 + 0.16 * detail), 0.48, fine);
      float chroma = smoothstep(0.20, 0.65, high - low);
      float halo = lit * lit * (1.0 - fine) * chroma * mix(0.08, 1.0, detail);
      float margin = (radius + 0.6 + 3.75 * sqrt(halo)) * pixelRatio;
      float along = (corner.x * 2.0 - 1.0) * margin;
      float across = corner.y * margin;
      vec3 position = mix(start, end, corner.x);
      position.xy += (axis * along + normal * across) * 2.0 / viewport;
      gl_Position = vec4(position, 1.0);
      segment = vec3(corner.x * span + along, across, span) / pixelRatio;
      profile = vec2(radius, halo);
      ink = mix(startColor, endColor, mix(range.x, range.y, corner.x));
    }`;
  const STROKE_FRAGMENT = `
    precision mediump float;
    varying mediump vec3 segment;
    varying lowp vec4 ink;
    varying mediump vec2 profile;
    void main() {
      float cap = segment.x - clamp(segment.x, 0.0, segment.z);
      float d = length(vec2(cap, segment.y));
      float core = 1.0 - smoothstep(profile.x - 0.48, profile.x + 0.48, d);
      float falloff = profile.y * (0.085 * exp2(-0.40 * d * d) + 0.038 * exp2(-0.14 * d * d));
      float alpha = ink.a * mix(falloff, 1.0, core);
      vec3 tube = min(vec3(1.0), ink.rgb * (1.045 + 0.085 * profile.y));
      vec3 rgb = mix(tube, vec3(1.0), core * profile.y * 0.08);
      gl_FragColor = vec4(rgb * alpha, alpha);
    }`;
  class NeonStrokes {
    constructor(gl, instancing) {
      this.instancing = instancing;
      const vs = shader(gl, gl.VERTEX_SHADER, STROKE_VERTEX);
      let fs;
      try { fs = shader(gl, gl.FRAGMENT_SHADER, STROKE_FRAGMENT); }
      catch (error) { gl.deleteShader(vs); throw error; }
      const program = this.program = gl.createProgram();
      gl.attachShader(program, vs); gl.attachShader(program, fs);
      gl.bindAttribLocation(program, 0, 'corner');
      gl.linkProgram(program); gl.deleteShader(vs); gl.deleteShader(fs);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const reason = gl.getProgramInfoLog(program);
        gl.deleteProgram(program); throw new Error('Could not link the neon stroke shader: ' + reason);
      }
      this.matrix = gl.getUniformLocation(program, 'matrix');
      this.viewport = gl.getUniformLocation(program, 'viewport');
      this.pixelRatio = gl.getUniformLocation(program, 'pixelRatio');
      this.ends = ['startPoint', 'startColor', 'endPoint', 'endColor'].map(name => gl.getAttribLocation(program, name));
      this.corners = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0,-1, 1,-1, 0,1, 1,1]), gl.STATIC_DRAW);
    }
    draw(gl, table, batches, ratio, width, height) {
      const ext = this.instancing;
      gl.useProgram(this.program);
      gl.uniformMatrix4fv(this.matrix, false, table);
      gl.uniform2f(this.viewport, width, height);
      gl.uniform1f(this.pixelRatio, ratio);
      // Premultiplied edges compose with the desktop background or the room.
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      for (const index of this.ends) {
        gl.enableVertexAttribArray(index); ext.vertexAttribDivisorANGLE(index, 1);
      }
      let draws = 0;
      for (let batch = 0; batch < 2; batch++) {
        const { buffer, count } = batches[batch];
        if (!count) continue;
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        this.ends.forEach((index, i) => gl.vertexAttribPointer(index, i % 2 ? 4 : 3, gl.FLOAT, false, 56, [0,12,28,40][i]));
        ext.drawArraysInstancedANGLE(gl.TRIANGLE_STRIP, 0, 4, count / 2);
        draws++;
      }
      for (const index of this.ends) {
        ext.vertexAttribDivisorANGLE(index, 0); gl.disableVertexAttribArray(index);
      }
      return draws;
    }
    dispose(gl) { gl.deleteBuffer(this.corners); gl.deleteProgram(this.program); }
  }
  class ArenaXRRenderer {
    constructor(gl){
      if(!gl)throw new Error('WebGL is required for the 3D arena.');
      this.gl=gl;this.models=new Map();this.terrainArena=null;this.terrainSignature=[];
      const vs=shader(gl,gl.VERTEX_SHADER,'attribute vec3 aPosition;attribute vec4 aColor;uniform mat4 uMatrix;varying lowp vec4 vColor;void main(){gl_Position=uMatrix*vec4(aPosition,1.0);vColor=aColor;}');
      const fs=shader(gl,gl.FRAGMENT_SHADER,'precision mediump float;varying lowp vec4 vColor;void main(){gl_FragColor=vColor;}');
      this.program=gl.createProgram();gl.attachShader(this.program,vs);gl.attachShader(this.program,fs);gl.linkProgram(this.program);gl.deleteShader(vs);gl.deleteShader(fs);
      if(!gl.getProgramParameter(this.program,gl.LINK_STATUS))throw new Error('WebGL line program could not link: '+gl.getProgramInfoLog(this.program));
      this.position=gl.getAttribLocation(this.program,'aPosition');this.color=gl.getAttribLocation(this.program,'aColor');this.matrix=gl.getUniformLocation(this.program,'uMatrix');
      this.batches=Array.from({length:3},()=>({buffer:gl.createBuffer(),count:0}));this.stats={segments:0,drawCalls:0};
    }
    upload(index,array,staticData=false){const gl=this.gl,b=this.batches[index];gl.bindBuffer(gl.ARRAY_BUFFER,b.buffer);gl.bufferData(gl.ARRAY_BUFFER,array,staticData?gl.STATIC_DRAW:gl.DYNAMIC_DRAW);b.count=array.length/7;}
    update(scene){
      this.desktop=!!scene.desktop;
      this.pixelRatio=scene.pixelRatio || this.gl.drawingBufferWidth / this.gl.canvas?.clientWidth || 1;
      if(this.desktop && scene.game) {
        // Reduce the halo when several small machines share a few screen pixels.
        const cell = this.gl.drawingBufferWidth / this.pixelRatio / scene.game.arena.width;
        this.pixelRatio *= Math.min(1, Math.max(.62, .45 + cell / 78));
      }
      if(this.strokes===undefined){
        this.strokes = null;
        const ext = this.gl.getExtension?.('ANGLE_instanced_arrays');
        if (ext) {
          try { this.strokes = new NeonStrokes(this.gl, ext); }
          catch (error) { console.warn('Using native lines for this graphics context.', error.message); }
        }
      }
      // Tracking loss hides the anchored arena without discarding its buffers.
      // Placement controls, detected planes and tracked input remain visible.
      this.tableVisible=scene.tableVisible!==false&&!!scene.game;
      if(this.tableVisible){
        const arena=scene.game.arena;
        if(this.terrainArena!==arena){
          const signature=arena.tiles.map(t=>t.id+':'+Number(Boolean(t.closed)));
          signature.push(...(arena.spawns||[]).map(spawn=>[spawn.player,spawn.x,spawn.y].join(':')));
          if(this.terrainSize!==arena.width||signature.length!==this.terrainSignature.length||signature.some((v,i)=>v!==this.terrainSignature[i])){this.upload(0,buildTerrain(scene.game),true);this.terrainSignature=signature;this.terrainSize=arena.width;}
          this.terrainArena=arena;
        }
        if(this.modelSeed!==arena.seed){this.models.clear();this.modelSeed=arena.seed;}
        // Ignore zoom and small tracking shifts between updates to facing labels.
        const attack=scene.human?.active&&scene.human.preview?.attack;
        const labels=scene.event?.hits?.length&&scene.progress>=.8 ||
          scene.human?.active&&scene.human.mode==='use'&&scene.human.switches?.length ||
          attack?.expected===true&&(attack.hits?.length||attack.friendlyRiskIds?.length||attack.intercepted);
        const dynamic={game:scene.game,event:scene.event,progress:scene.progress||0,selectedId:scene.selectedId,hoverId:scene.hoverId,human:scene.human,desktop:!!scene.desktop,railTurns:scene.railTurns||0,
          viewer:labels&&scene.viewerLocal?Core.normalize(scene.viewerLocal).map(v=>Math.round(v*64)).join(','):null,
          ui:JSON.stringify([(scene.buttons||[]).map(b=>[b.id,b.label,b.x,b.y,b.z,b.width,b.depth,!!b.disabled,!!b.active,b.color,b.frame,!!b.contextual,b.connector]),scene.desktop?null:scene.statusLines||[]])};
        const last=this.lastDynamic;
        if(!last||Object.keys(dynamic).some(key=>dynamic[key]!==last[key])){
          this.upload(1,buildDynamic(scene,this.models));this.lastDynamic=dynamic;
        }
      }
      this.upload(2,buildWorld(scene));
      this.stats.segments=this.batches.reduce((sum,b,i)=>sum+(i===2||this.tableVisible?b.count/2:0),0);
      this.stats.drawCalls=0;
    }
    draw(viewProjection,tableMatrix,viewport){
      const gl=this.gl;
      const table=this.tableVisible?multiply(viewProjection,tableMatrix):viewProjection;
      const width = this.desktop ? gl.drawingBufferWidth : viewport?.width;
      const height = this.desktop ? gl.drawingBufferHeight : viewport?.height;
      const neon = this.strokes && this.tableVisible && width > 0 && height > 0;
      this.stats.drawCalls = 0;
      if (neon) {
        // XR uses physical eye pixels. The canvas may have an unrelated size.
        const ratio = this.desktop ? this.pixelRatio : Math.max(1, Math.min(1.55, Math.min(width, height) / 1200));
        this.stats.drawCalls = this.strokes.draw(gl,table,this.batches,ratio,width,height);
        if (!this.batches[2].count) return;
      }
      gl.useProgram(this.program);gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);gl.disable(gl.CULL_FACE);gl.lineWidth(1);
      gl.enableVertexAttribArray(this.position);gl.enableVertexAttribArray(this.color);
      this.batches.forEach((batch,i)=>{if(!batch.count||(i<2&&(!this.tableVisible||neon)))return;gl.bindBuffer(gl.ARRAY_BUFFER,batch.buffer);gl.vertexAttribPointer(this.position,3,gl.FLOAT,false,28,0);gl.vertexAttribPointer(this.color,4,gl.FLOAT,false,28,12);gl.uniformMatrix4fv(this.matrix,false,i===2?viewProjection:table);gl.drawArrays(gl.LINES,0,batch.count);this.stats.drawCalls++;});
    }
    dispose(){const gl=this.gl;this.strokes?.dispose(gl);this.batches.forEach(b=>gl.deleteBuffer(b.buffer));gl.deleteProgram(this.program);this.models.clear();}
  }
  ArenaXRRenderer.buildTerrain=buildTerrain;
  ArenaXRRenderer.buildDynamic=buildDynamic;
  ArenaXRRenderer.buildWorld=buildWorld;
  ArenaXRRenderer.buildInterface=buildInterface;
  ArenaXRRenderer.pathPosition=pathPosition;
  ArenaXRRenderer.buttonFrame=Core.buttonFrame;
  return ArenaXRRenderer;
});
