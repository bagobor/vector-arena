/* Detected-surface placement and one device-managed persistent arena anchor. */
(function (root, factory) {
  'use strict';
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./xr-surfaces.js') : root.ArenaXRSurfaces);
  if (node) module.exports = api;
  if (root) root.ArenaXRPlacement = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Surfaces) {
  'use strict';
  const STORAGE_KEY = 'vector-arena:placement:v1', LIFT = .008;
  const SOURCES = ['table', 'desk', 'surface', 'manual', 'adjusted'];
  const finitePoint = value => value?.length === 3 && Array.from(value).every(Number.isFinite);
  const validMatrix = value => Surfaces.validRigidMatrix(value);
  const validTable = table => table && finitePoint(table.position) && Number.isFinite(table.yaw) && Number.isFinite(table.scale) && table.scale >= .7 && table.scale <= 1.8;
  const yawOf = matrix => Math.atan2(-matrix[2], matrix[0]);
  function matrixFor(table) {
    const c = Math.cos(table.yaw), s = Math.sin(table.yaw);
    const m = validMatrix(table.matrix) && Math.abs(Math.atan2(Math.sin(yawOf(table.matrix) - table.yaw), Math.cos(yawOf(table.matrix) - table.yaw))) < 1e-5
      ? Array.from(table.matrix) : [c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,0,1];
    [m[12], m[13], m[14]] = table.position;
    return m;
  }
  function tableFromMatrix(matrix, scale) {
    return { position: [matrix[12], matrix[13], matrix[14]], yaw: yawOf(matrix), scale, matrix: Array.from(matrix) };
  }
  const copyTable = table => validTable(table) ? tableFromMatrix(matrixFor(table), table.scale) : null;
  function multiply(a, b) {
    const out = Array(16).fill(0);
    for (let c=0;c<4;c++) for (let r=0;r<4;r++) for(let k=0;k<4;k++) out[c*4+r] += a[k*4+r]*b[c*4+k];
    return out;
  }
  function quaternion(matrix) {
    const m=matrix, trace=m[0]+m[5]+m[10]; let x,y,z,w,s;
    if(trace>0){s=Math.sqrt(trace+1)*2;w=.25*s;x=(m[6]-m[9])/s;y=(m[8]-m[2])/s;z=(m[1]-m[4])/s;}
    else if(m[0]>m[5]&&m[0]>m[10]){s=Math.sqrt(1+m[0]-m[5]-m[10])*2;w=(m[6]-m[9])/s;x=.25*s;y=(m[4]+m[1])/s;z=(m[8]+m[2])/s;}
    else if(m[5]>m[10]){s=Math.sqrt(1+m[5]-m[0]-m[10])*2;w=(m[8]-m[2])/s;x=(m[4]+m[1])/s;y=.25*s;z=(m[9]+m[6])/s;}
    else{s=Math.sqrt(1+m[10]-m[0]-m[5])*2;w=(m[1]-m[4])/s;x=(m[8]+m[2])/s;y=(m[9]+m[6])/s;z=.25*s;}
    const length=Math.hypot(x,y,z,w)||1;return {x:x/length,y:y/length,z:z/length,w:w/length};
  }
  function feature(session, name) {
    const enabled = session?.enabledFeatures;
    return enabled == null || Array.from(enabled).includes(name);
  }
  function safeDelete(anchor) { try { anchor?.delete(); } catch (_) { /* Already deleted or ended. */ } }
  function reason(error) { return error?.message || String(error); }

  class Manager {
    constructor(options = {}) {
      try { this.storage = Object.hasOwn(options, 'storage') ? options.storage : globalThis.localStorage; }
      catch (_) { this.storage = null; }
      this.makeTransform = options.makeTransform || ((position, orientation) => new XRRigidTransform(position, orientation));
      this.tracker = new Surfaces.Tracker(); this.generation = 0; this.revision = 0; this.session = null;
      this.phase = 'inactive'; this.message = 'Physical-table placement is available in passthrough.';
      this.table = null; this.anchor = null; this.currentHandle = null; this.surface = null;
      this.record = null; this.storageIssue = null; this._readRecord();
      this.pendingForget = new Set(); this.hasPlacement = false;
      this.candidates = []; this.hover = null; this.pending = null; this.backup = null; this.saved = false;
      this.scanAttempted = false; this.scanPending = false; this.createSupported = null; this.startedAt = null;
      this.referenceInvalid = false;
    }
    get active() { return !!this.session && this.mode === 'immersive-ar'; }
    get isSelecting() { return this.active && this.phase === 'searching'; }
    _readRecord() {
      this.record = null; this.storageIssue = null;
      if (!this.storage) { this.storageIssue = 'Browser storage is unavailable.'; return; }
      try {
        const raw = this.storage.getItem(STORAGE_KEY);
        if (!raw) return;
        const record = JSON.parse(raw);
        if (record?.version !== 1 || typeof record.handle !== 'string' || !record.handle.trim() || record.handle.length > 512 ||
            !Number.isFinite(record.scale) || record.scale < .7 || record.scale > 1.8 || !SOURCES.includes(record.source)) throw new Error('Invalid placement record');
        this.record = { version:1, handle:record.handle, scale:record.scale, source:record.source };
      } catch (_) { this.storageIssue = 'Saved placement could not be read. Choose a new table.'; }
    }
    _token() { return { generation:this.generation, revision:this.revision, session:this.session }; }
    _current(token) { return this.active && token.session === this.session && token.generation === this.generation && token.revision === this.revision; }
    _cleanup(anchor, session, handle = null) {
      if (anchor === this.anchor) return;
      if (handle && handle !== this.record?.handle && typeof session?.deletePersistentAnchor === 'function') {
        try { Promise.resolve(session.deletePersistentAnchor(handle)).catch(() => {}); } catch (_) { /* Best effort on ended sessions. */ }
      }
      safeDelete(anchor);
    }
    begin(session, space, options = {}) {
      this.end(); this.session = session; this.space = space; this.mode = options.mode; this.floor = !!options.floor;
      this.sessionOnly = !!options.sessionOnly;
      this.table = copyTable(options.table); this.source = 'manual'; this.saved = false;
      this.hasPlacement = false;
      this.readyMessage = null; this.scale = null;
      this.tracker = new Surfaces.Tracker(); this.candidates = []; this.hover = null;
      this.scanAttempted = false; this.scanPending = false; this.createSupported = null; this.startedAt = null;
      this.referenceInvalid = false;
      this._readRecord();
      if (!this.active) { this.phase = 'inactive'; return this.view(); }
      this.phase = 'searching'; this.message = this.storageIssue || 'Look for a detected table or desk. Point and pinch to place the arena.';
      if (this.record && !this.sessionOnly) this.retrySaved();
      return this.view();
    }
    retrySaved() {
      if (!this.active || !this.record) return false;
      if(this.pendingForget.has(this.record.handle)){this.message='This saved placement is being forgotten. Choose a new table or wait for completion.';return false;}
      this.revision++; this.pending = null; this.backup = null; this.hover = null;
      if (!feature(this.session,'anchors') || typeof this.session.restorePersistentAnchor !== 'function') {
        this.phase = 'searching'; this.message = 'Saved anchors cannot be restored here. Choose a table or use Manual.'; return false;
      }
      if (this.anchor && this.currentHandle === this.record.handle) {
        this.phase = 'locating'; this.saved = true; this.message = 'Locating the saved arena…'; return true;
      }
      this.phase = 'restoring'; this.message = 'Restoring saved placement. Look around the room.';
      const token=this._token(), session=this.session, record={...this.record};
      let operation;
      try { operation=session.restorePersistentAnchor(record.handle); }
      catch(error){this.phase='searching';this.message='Could not restore saved placement: '+reason(error)+'. Retry or choose a new table.';return false;}
      Promise.resolve(operation).then(anchor=>{
        if(!this._current(token)){this._cleanup(anchor,session);return;}
        if(!anchor?.anchorSpace)throw new Error('Restored anchor has no tracking space.');
        const old=this.anchor;this.anchor=anchor;this.currentHandle=record.handle;this.surface=null;
        this.source=record.source;this.table=this.table?{...this.table,scale:record.scale}:null;this.scale=record.scale;
        this.saved=true;this.phase='locating';this.message='Locating the saved arena…';if(old!==anchor)safeDelete(old);
      }).catch(error=>{
        if(!this._current(token))return;
        this.phase='searching';this.saved=false;this.message='Could not restore saved placement: '+reason(error)+'. Retry or choose a new table.';
      });
      return true;
    }
    aim(ray) {
      if(!this.isSelecting){this.hover=null;return null;}
      this.hover=this.tracker.pick(ray,this.candidates,this.table?.scale||1.2,this.viewerYaw||0);
      return this.hover;
    }
    select(ray) {
      if(!this.isSelecting)return false;
      const hit=this.aim(ray);
      if(!hit){this.message='Aim at a detected table outline. Use Scan room or Manual if none appear.';return true;}
      if(!hit.valid){this.message=hit.reason||'Point nearer the center of a large enough surface.';return true;}
      this.revision++;this.backup=this._snapshot();
      this.pending={kind:'surface',plane:hit.candidate.plane,localPoint:hit.localPoint.slice(),localYaw:hit.localYaw,scale:hit.scale,source:hit.candidate.kind};
      this.table=this._surfaceTable(this.pending,hit.candidate);
      this.hasPlacement=true;
      this.phase='committing';this.saved=false;this.message='Anchoring the arena on this surface…';
      return true;
    }
    _snapshot() { return { table:copyTable(this.table),anchor:this.anchor,handle:this.currentHandle,surface:this.surface,source:this.source,saved:this.saved,phase:this.phase,message:this.message,hasPlacement:this.hasPlacement }; }
    beginEdit(table) {
      if(!this.active||!['placed','surface','manual'].includes(this.phase)||!validTable(table))return false;
      this.revision++;this.backup=this._snapshot();this.pending=null;this.table=copyTable(table);
      this.phase='editing';this.message='Adjust the arena; release the grab to save its new position.';return true;
    }
    edit(table) {
      if(!this.active||this.phase!=='editing'||!validTable(table))return false;
      this.table=copyTable(table);return true;
    }
    requestCommit() {
      if(!this.active||this.phase!=='editing'||!validTable(this.table))return false;
      this.revision++;this.pending={kind:'manual',table:copyTable(this.table),scale:this.table.scale,source:'adjusted'};
      this.phase='committing';this.saved=false;this.message='Saving the adjusted arena position…';return true;
    }
    cancelEdit() {
      if(!this.active||!['editing','committing'].includes(this.phase))return false;
      this.revision++;this.pending=null;
      if(this.backup){const b=this.backup;this.anchor=b.anchor;this.currentHandle=b.handle;this.surface=b.surface;this.source=b.source;this.saved=b.saved;this.table=copyTable(b.table);this.hasPlacement=!!b.hasPlacement;this.phase=b.anchor?'locating':b.surface?'surface':b.phase==='manual'?'manual':'searching';}
      else this.phase=this.anchor?'locating':this.surface?'surface':'searching';
      this.backup=null;this.message='Adjustment cancelled. Restoring the previous placement.';return true;
    }
    reselect() {
      if(!this.active)return false;
      this.revision++;this.pending=null;this.backup=null;this.hover=null;
      this.phase='searching';this.message='Choose a detected table or desk. Your previous saved placement is kept until replacement succeeds.';return true;
    }
    referenceReset() {
      if(!this.active)return false;
      if(this.phase==='editing')this.cancelEdit();
      this.referenceInvalid=true;this.hover=null;this.candidates=[];this.hasPlacement=false;
      // Plane-local queued poses survive a reference-origin change. A manual
      // pose that has not yet reached createAnchor still uses the old origin.
      if(this.pending?.kind==='manual'){this.cancelEdit();this.hasPlacement=false;this.phase=this._usablePhase();}
      else if(this.phase==='manual')this.phase='searching';
      else if(this.anchor&&!['committing','restoring','forgetting'].includes(this.phase))this.phase='locating';
      else if(this.surface&&this.phase!=='committing')this.phase='lost';
      this.message='Reference space changed. Locating the anchored arena; manual positions need placement again.';
      return true;
    }
    useManual(table) {
      if(!this.active||!validTable(table))return false;
      this.revision++;this.backup=this._snapshot();this.table=copyTable(table);
      this.referenceInvalid=false;this.hasPlacement=true;
      this.pending={kind:'manual',table:copyTable(table),scale:table.scale,source:'manual'};
      this.phase='committing';this.saved=false;this.message='Placing the arena manually…';return true;
    }
    _surfaceTable(surface, candidate) {
      const c=Math.cos(surface.localYaw),s=Math.sin(surface.localYaw),p=surface.localPoint;
      const local=[c,0,-s,0,0,1,0,0,s,0,c,0,p[0],LIFT,p[2],1];
      return tableFromMatrix(multiply(candidate.matrix,local),surface.scale);
    }
    _fallback(plan, message) {
      const old=this.anchor;this.anchor=null;this.currentHandle=null;this.saved=false;this.backup=null;
      this.surface=plan.kind==='surface'?plan:null;this.source=plan.source;
      if(plan.table)this.table=copyTable(plan.table);
      this.hasPlacement=!!this.table&&!this.referenceInvalid;
      this.phase=this.surface?'surface':this.referenceInvalid?'searching':'manual';
      this.message=this.readyMessage=message+(this.referenceInvalid&&!this.surface?' The reference space changed; choose a new placement.':'')+(this.record?' The earlier saved placement is retained.':'');safeDelete(old);
    }
    _adopt(anchor,handle,plan,saved,message) {
      const old=this.anchor;this.anchor=anchor;this.currentHandle=handle;this.surface=null;this.scale=plan.scale;
      this.source=plan.source;this.saved=saved;this.backup=null;this.phase='locating';this.message=message;
      this.readyMessage=message;if(old!==anchor)safeDelete(old);
    }
    _create(frame,plan) {
      const token=this._token(),session=this.session;
      let position,orientation,space;
      if(plan.kind==='surface'){
        const candidate=this.candidates.find(c=>c.plane===plan.plane);
        if(!candidate){this.cancelEdit();this.message='That surface is no longer tracked. Choose it again.';return;}
        // Polygon fit was checked on selection; validate again after any room update.
        if(!Surfaces.footprintFits(candidate.polygon,plan.localPoint,plan.localYaw,plan.scale)){this.cancelEdit();this.message='The surface changed or no longer fits the arena. Choose a new point.';return;}
        this.table=this._surfaceTable(plan,candidate);plan.table=copyTable(this.table);
        position={x:plan.localPoint[0],y:LIFT,z:plan.localPoint[2]};orientation={x:0,y:Math.sin(plan.localYaw/2),z:0,w:Math.cos(plan.localYaw/2)};space=plan.plane.planeSpace;
      }else{
        const matrix=matrixFor(plan.table);position={x:matrix[12],y:matrix[13],z:matrix[14]};orientation=quaternion(matrix);space=this.space;
        this.table=copyTable(plan.table);
      }
      if(!feature(session,'anchors')||typeof frame.createAnchor!=='function'){
        this.createSupported=false;this._fallback(plan,'Placement is available for this session only; anchors are unavailable.');return;
      }
      this.createSupported=true;
      let operation;
      try { operation=frame.createAnchor(this.makeTransform(position,orientation),space); }
      catch(error){this._fallback(plan,'Could not create an anchor: '+reason(error)+'. Using this session only.');return;}
      Promise.resolve(operation).then(async anchor=>{
        if(!this._current(token)){this._cleanup(anchor,session);return;}
        if(!anchor?.anchorSpace)throw new Error('Created anchor has no tracking space.');
        if(this.sessionOnly){
          this._adopt(anchor,null,plan,false,'Shared table anchored for this session.');return;
        }
        if(!this.storage||typeof anchor.requestPersistentHandle!=='function'){
          this._adopt(anchor,null,plan,false,'Arena anchored for this session only; persistent storage is unavailable.');return;
        }
        let handle;
        try { handle=await anchor.requestPersistentHandle(); }
        catch(error){if(!this._current(token)){this._cleanup(anchor,session);return;}this._adopt(anchor,null,plan,false,'Arena anchored for this session only. Saving failed: '+reason(error)+(this.record?'. The earlier saved placement is retained.':''));return;}
        if(!this._current(token)){this._cleanup(anchor,session,handle);return;}
        if(typeof handle!=='string'||!handle.trim()||handle.length>512){this._cleanup(anchor,session,handle);this._fallback(plan,'The browser returned an invalid saved-anchor handle. Using this session only.');return;}
        const previous=this.record,record={version:1,handle,scale:plan.scale,source:plan.source};
        try { this.storage.setItem(STORAGE_KEY,JSON.stringify(record)); }
        catch(_){this._cleanup(anchor,session,handle);this._fallback(plan,'Browser storage could not save this position. Using this session only.');return;}
        this.record=record;this.storageIssue=null;
        this._adopt(anchor,handle,plan,true,'Arena anchored and saved on this headset/browser.');
        if(previous&&previous.handle!==handle&&!this.pendingForget.has(previous.handle)&&typeof session.deletePersistentAnchor==='function'){
          try { await session.deletePersistentAnchor(previous.handle); }
          catch(_){if(this._current(token))this.message=this.readyMessage='Arena saved. The previous anchor could not be removed.';}
        }
      }).catch(error=>{
        if(!this._current(token))return;
        this._fallback(plan,'Could not create an anchor: '+reason(error)+'. Using this session only.');
      });
    }
    update(frame, options = {}) {
      if(!this.active)return this.view();
      if(this.startedAt===null&&Number.isFinite(options.time))this.startedAt=options.time;
      if(validMatrix(options.viewerMatrix))this.viewerYaw=yawOf(options.viewerMatrix);
      try { this.candidates=feature(this.session,'plane-detection')?this.tracker.update(frame,this.space,{floor:this.floor}):[]; }
      catch(_){this.candidates=[];}
      if(this.pending){const plan=this.pending;this.pending=null;this._create(frame,plan);}
      if(['placed','locating','lost'].includes(this.phase)&&this.anchor){
        let pose;try{pose=frame.getPose(this.anchor.anchorSpace,this.space);}catch(_){pose=null;}
        if(validMatrix(pose?.transform?.matrix)){
          this.table=tableFromMatrix(pose.transform.matrix,this.scale||this.record?.scale||this.table?.scale||1.2);
          this.referenceInvalid=false;
          this.hasPlacement=true;
          this.phase='placed';this.message=this.readyMessage||(this.saved?'Saved arena restored on this headset/browser.':'Arena anchored for this session only.');
        }else{this.phase='lost';this.message='Locating the arena anchor. Look around; gameplay is paused until tracking returns.';}
      }else if((this.phase==='surface'||this.phase==='lost')&&this.surface){
        const candidate=this.candidates.find(c=>c.plane===this.surface.plane);
        if(candidate){this.table=this._surfaceTable(this.surface,candidate);this.referenceInvalid=false;this.hasPlacement=true;this.phase='surface';this.message=this.readyMessage||'On the selected surface for this session only.';}
        else{this.phase='lost';this.message='The selected surface is no longer tracked. Choose a table or use Manual.';}
      }
      if(this.isSelecting&&!this.candidates.length&&!this.hover&&Number.isFinite(options.time)&&options.time-this.startedAt>=3000)
        this.message=feature(this.session,'plane-detection')&&this.tracker.available!==false?'No suitable table is visible. Complete room setup, choose Scan room, or use Manual.':'Table detection is unavailable here. Use Manual placement.';
      return this.view();
    }
    scanRoom() {
      if(!this.view().canScan)return Promise.resolve(false);
      this.scanAttempted=true;this.scanPending=true;this.message='Room setup requested. Detected tables will appear when room data is available.';
      const token=this._token();let operation;
      try{operation=this.session.initiateRoomCapture();}catch(error){this.scanPending=false;this.message='Room setup could not start: '+reason(error);return Promise.resolve(false);}
      const currentSession=()=>this.active&&token.session===this.session&&token.generation===this.generation;
      return Promise.resolve(operation).then(()=>{if(currentSession()){this.scanPending=false;if(this.isSelecting)this.message='Room setup finished. Looking for suitable tables…';}return true;},error=>{if(currentSession()){this.scanPending=false;if(this.isSelecting)this.message='Room setup could not finish: '+reason(error);}return false;});
    }
    _usablePhase() {
      if(this.anchor)return 'locating';
      if(this.surface)return 'surface';
      return this.table&&this.hasPlacement&&!this.referenceInvalid?'manual':'searching';
    }
    async forget() {
      if(!this.view().canForget)return false;
      this.revision++;this.pending=null;const token=this._token(),record={...this.record},session=this.session;
      this.pendingForget.add(record.handle);this.phase='forgetting';this.message='Forgetting this saved arena placement…';
      try { await session.deletePersistentAnchor(record.handle); }
      catch(error) {
        this.pendingForget.delete(record.handle);
        if(this._current(token)){this.phase=this._usablePhase();this.backup=null;this.saved=!!this.currentHandle&&this.currentHandle===this.record?.handle;this.message='Could not forget saved placement: '+reason(error);}
        return false;
      }
      this.pendingForget.delete(record.handle);
      // Durable deletion has happened even if the UI entered another mode or
      // session while awaiting it. Reconcile by handle, never by UI token.
      let storageCleared=true;
      try {
        const raw=this.storage?.getItem(STORAGE_KEY),stored=raw?JSON.parse(raw):null;
        if(stored?.handle===record.handle)this.storage.removeItem(STORAGE_KEY);
      } catch(_){storageCleared=false;}
      if(this.record?.handle===record.handle)this.record=null;
      const deletedCurrent=this.currentHandle===record.handle;
      if(deletedCurrent){safeDelete(this.anchor);this.anchor=null;this.currentHandle=null;this.surface=null;this.saved=false;}
      if(this.backup?.handle===record.handle)this.backup={...this.backup,anchor:null,handle:null,saved:false,phase:this.backup.hasPlacement?'manual':'searching'};
      if(this._current(token)) {
        this.phase=this._usablePhase();this.backup=null;
        this.message=storageCleared?'Saved placement forgotten. The current position is not saved.':'The headset anchor was forgotten, but browser storage could not be cleared.';
      } else if(deletedCurrent&&['placed','locating','lost'].includes(this.phase)) {
        this.phase=this._usablePhase();this.message='The saved anchor was forgotten. This position is not saved.';
      }
      return storageCleared;
    }
    view() {
      const visible=!this.referenceInvalid&&!!this.table&&['placed','surface','manual','editing','committing','forgetting'].includes(this.phase);
      return { phase:this.phase,message:this.message,table:copyTable(this.table),tableVisible:!this.active||visible,
        blocksGame:this.active&&(this.referenceInvalid||!['placed','surface','manual'].includes(this.phase)),
        candidates:this.isSelecting?this.candidates:[],hover:this.isSelecting||this.phase==='committing'?this.hover:null,
        saved:this.saved,hasSaved:!!this.record,
        canScan:this.active&&feature(this.session,'plane-detection')&&typeof this.session.initiateRoomCapture==='function'&&!this.scanAttempted&&!this.scanPending,
        canForget:this.active&&!!this.record&&!this.pendingForget.has(this.record.handle)&&typeof this.session.deletePersistentAnchor==='function'&&this.phase!=='forgetting',
        canRetry:this.active&&!!this.record&&!this.pendingForget.has(this.record.handle)&&typeof this.session.restorePersistentAnchor==='function'&&!['restoring','committing'].includes(this.phase),
        canSave:this.active&&!this.sessionOnly&&this.hasPlacement&&!this.referenceInvalid&&!!this.table&&!!this.storage&&feature(this.session,'anchors')&&this.createSupported!==false&&
          (!this.anchor||typeof this.anchor.requestPersistentHandle==='function')&&['placed','surface','manual'].includes(this.phase),
        scanPending:this.scanPending };
    }
    diagnostics() {
      return {active:this.active,phase:this.phase,saved:this.saved,hasSaved:!!this.record,surfaceCount:this.candidates.length,
        planeDetection:this.active&&feature(this.session,'plane-detection')&&this.tracker.available!==false,anchors:this.createSupported,
        persistentAnchors:this.active&&typeof this.session.restorePersistentAnchor==='function',storageAvailable:!!this.storage&&!this.storageIssue,
        scanAttempted:this.scanAttempted,scanPending:this.scanPending};
    }
    end() {
      this.generation++;this.revision++;this.pending=null;this.backup=null;
      safeDelete(this.anchor);this.anchor=null;this.currentHandle=null;this.surface=null;this.session=null;this.space=null;
      this.phase='inactive';this.saved=false;this.candidates=[];this.hover=null;this.scanPending=false;
      this.referenceInvalid=false;this.hasPlacement=false;
    }
  }
  return Object.freeze({ Manager, STORAGE_KEY, tableFromMatrix, matrixFor, quaternion });
});
