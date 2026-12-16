/* Detected horizontal surface geometry. Native room data never leaves this module. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ArenaXRSurfaces = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const EPS = 1e-7, MIN_SCALE = .7, MAX_SCALE = 1.8, MARGIN = .025;
  const MAX_CANDIDATES = 16, MAX_VERTICES = 128, MAX_PLANES = 512;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const point2 = point => Array.isArray(point) ? point.length === 2 ? [point[0], point[1]] : [point[0], point[2]] : [point?.x, point?.z];
  const finitePoint = (point, length) => Array.isArray(point) && point.length === length && point.every(Number.isFinite);
  const cross2 = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const equal2 = (a, b) => Math.abs(a[0] - b[0]) <= EPS && Math.abs(a[1] - b[1]) <= EPS;
  const dot3 = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
  function transformPoint(matrix, point, w = 1) {
    return [matrix[0] * point[0] + matrix[4] * point[1] + matrix[8] * point[2] + matrix[12] * w,
      matrix[1] * point[0] + matrix[5] * point[1] + matrix[9] * point[2] + matrix[13] * w,
      matrix[2] * point[0] + matrix[6] * point[1] + matrix[10] * point[2] + matrix[14] * w];
  }
  function validRigidMatrix(matrix) {
    if (!matrix || matrix.length !== 16 || !Array.from(matrix).every(Number.isFinite)) return false;
    if ([3, 7, 11].some(i => Math.abs(matrix[i]) > 1e-5) || Math.abs(matrix[15] - 1) > 1e-5) return false;
    const x = [matrix[0], matrix[1], matrix[2]], y = [matrix[4], matrix[5], matrix[6]], z = [matrix[8], matrix[9], matrix[10]];
    if ([x, y, z].some(v => Math.abs(dot3(v, v) - 1) > .002) || Math.abs(dot3(x, y)) > .001 || Math.abs(dot3(x, z)) > .001 || Math.abs(dot3(y, z)) > .001) return false;
    const cross = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
    return Math.abs(dot3(cross, z) - 1) <= .002;
  }
  function rigidInverse(matrix) {
    if (!validRigidMatrix(matrix)) return null;
    const out = [matrix[0], matrix[4], matrix[8], 0, matrix[1], matrix[5], matrix[9], 0, matrix[2], matrix[6], matrix[10], 0, 0, 0, 0, 1];
    const translated = transformPoint(out, [matrix[12], matrix[13], matrix[14]], 0);
    out[12] = -translated[0]; out[13] = -translated[1]; out[14] = -translated[2];
    return out;
  }
  function onSegment(point, a, b) {
    return Math.abs(cross2(a, b, point)) <= EPS && point[0] >= Math.min(a[0], b[0]) - EPS && point[0] <= Math.max(a[0], b[0]) + EPS &&
      point[1] >= Math.min(a[1], b[1]) - EPS && point[1] <= Math.max(a[1], b[1]) + EPS;
  }
  function properIntersection(a, b, c, d) {
    return cross2(a, b, c) * cross2(a, b, d) < -EPS * EPS && cross2(c, d, a) * cross2(c, d, b) < -EPS * EPS;
  }
  function intersects(a, b, c, d) {
    return properIntersection(a, b, c, d) || onSegment(a, c, d) || onSegment(b, c, d) || onSegment(c, a, b) || onSegment(d, a, b);
  }
  function polygonData(source) {
    if (!source || typeof source[Symbol.iterator] !== 'function') return null;
    const polygon = [];
    for (const raw of source) {
      if (polygon.length > MAX_VERTICES) return null;
      const point = point2(raw);
      if (!finitePoint(point, 2) || (!Array.isArray(raw) && raw.y !== undefined && (!Number.isFinite(raw.y) || Math.abs(raw.y) > 1e-4))) return null;
      if (!polygon.length || !equal2(point, polygon.at(-1))) polygon.push(point);
    }
    if (polygon.length > 1 && equal2(polygon[0], polygon.at(-1))) polygon.pop();
    if (polygon.length < 3 || polygon.length > MAX_VERTICES) return null;
    let twiceArea = 0;
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length];
      twiceArea += a[0] * b[1] - a[1] * b[0];
      for (let j = i + 1; j < polygon.length; j++) {
        if (j === i + 1 || i === 0 && j === polygon.length - 1) continue;
        if (intersects(a, b, polygon[j], polygon[(j + 1) % polygon.length])) return null;
      }
    }
    return Math.abs(twiceArea) > 1e-6 ? polygon : null;
  }
  function inside(point, polygon) {
    let result = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const a = polygon[j], b = polygon[i];
      if (onSegment(point, a, b)) return true;
      if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) result = !result;
    }
    return result;
  }
  function pointDistance(point, a, b) {
    const dx = b[0] - a[0], dz = b[1] - a[1], denominator = dx * dx + dz * dz;
    const t = denominator ? clamp(((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / denominator, 0, 1) : 0;
    return Math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dz);
  }
  function segmentDistance(a, b, c, d) {
    return intersects(a, b, c, d) ? 0 : Math.min(pointDistance(a, c, d), pointDistance(b, c, d), pointDistance(c, a, b), pointDistance(d, a, b));
  }
  function footprint(center, yaw, scale) {
    const c = Math.cos(yaw), s = Math.sin(yaw), half = scale / 2;
    return [[-half, -half], [half, -half], [half, half], [-half, half]]
      .map(([x, z]) => [center[0] + c * x + s * z, center[1] - s * x + c * z]);
  }
  function fits(polygon, center, yaw, scale, margin) {
    const board = footprint(center, yaw, scale);
    if (!inside(center, polygon) || board.some(point => !inside(point, polygon))) return false;
    for (let i = 0; i < 4; i++) for (let j = 0; j < polygon.length; j++) {
      const a = board[i], b = board[(i + 1) % 4], c = polygon[j], d = polygon[(j + 1) % polygon.length];
      if (properIntersection(a, b, c, d) || segmentDistance(a, b, c, d) + EPS < margin) return false;
    }
    return true;
  }
  function footprintFits(source, center, yaw, scale, margin = MARGIN) {
    const polygon = polygonData(source), point = point2(center);
    return !!polygon && finitePoint(point, 2) && Number.isFinite(yaw) && Number.isFinite(scale) && scale > 0 && Number.isFinite(margin) && margin >= 0 && fits(polygon, point, yaw, scale, margin);
  }
  function fitScale(source, center, yaw, desiredScale = 1.2, margin = MARGIN) {
    const polygon = polygonData(source), point = point2(center);
    if (!polygon || !finitePoint(point, 2) || !Number.isFinite(yaw) || !Number.isFinite(desiredScale) || !Number.isFinite(margin) || margin < 0) return null;
    const desired = clamp(desiredScale, MIN_SCALE, MAX_SCALE);
    if (!fits(polygon, point, yaw, MIN_SCALE, margin)) return null;
    if (fits(polygon, point, yaw, desired, margin)) return desired;
    let low = MIN_SCALE, high = desired;
    for (let i = 0; i < 24; i++) { const mid = (low + high) / 2; if (fits(polygon, point, yaw, mid, margin)) low = mid; else high = mid; }
    return low;
  }
  function pick(ray, candidates, desiredScale = 1.2, viewerYaw = 0) {
    if (!finitePoint(ray?.origin, 3) || !finitePoint(ray?.direction, 3) || !Array.isArray(candidates) || !Number.isFinite(viewerYaw) || !Number.isFinite(desiredScale)) return null;
    const magnitude = Math.hypot(...ray.direction); if (magnitude < EPS) return null;
    const direction = ray.direction.map(value => value / magnitude);
    let nearest = null;
    for (const candidate of candidates) {
      if (!validRigidMatrix(candidate?.matrix) || !candidate.inverse || !candidate.polygon?.length) continue;
      const origin = transformPoint(candidate.inverse, ray.origin), vector = transformPoint(candidate.inverse, direction, 0);
      if (Math.abs(vector[1]) < EPS) continue;
      const distance = -origin[1] / vector[1];
      if (distance < 0 || !Number.isFinite(distance) || nearest && distance >= nearest.distance) continue;
      const localPoint = [origin[0] + distance * vector[0], 0, origin[2] + distance * vector[2]];
      if (!inside([localPoint[0], localPoint[2]], candidate.polygon)) continue;
      nearest = { candidate, localPoint, distance };
    }
    if (!nearest) return null;
    const { candidate, localPoint, distance } = nearest;
    const localForward = transformPoint(candidate.inverse, [Math.cos(viewerYaw), 0, -Math.sin(viewerYaw)], 0);
    const localYaw = Math.atan2(-localForward[2], localForward[0]);
    const fitted = fitScale(candidate.polygon, localPoint, localYaw, desiredScale), scale = fitted ?? MIN_SCALE;
    const board = footprint([localPoint[0], localPoint[2]], localYaw, scale);
    return { candidate, position: transformPoint(candidate.matrix, localPoint), localPoint, localYaw, scale,
      valid: fitted !== null, footprint: board.map(([x, z]) => transformPoint(candidate.matrix, [x, 0, z])), distance,
      reason: fitted === null ? 'Aim nearer the middle of a surface that can fit a 0.7 m arena.' : fitted < desiredScale - EPS ? 'Arena resized to fit this surface.' : 'Pinch or press the trigger to place the arena here.' };
  }
  class Tracker {
    constructor() { this.ids = new WeakMap(); this.geometry = new WeakMap(); this.nextId = 1; this.candidates = []; this.available = false; }
    update(frame, referenceSpace, options = {}) {
      this.candidates = []; this.available = false;
      let detected;
      try { detected = frame?.detectedPlanes; } catch (_) { return this.candidates; }
      if (!detected || typeof detected[Symbol.iterator] !== 'function') return this.candidates;
      this.available = true;
      if (typeof frame.getPose !== 'function') return this.candidates;
      const ordered = []; let scanned = 0;
      for (const plane of detected) {
        if (scanned++ >= MAX_PLANES) break;
        if (!plane || typeof plane !== 'object') continue;
        const semantic = typeof plane.semanticLabel === 'string' ? plane.semanticLabel.trim().toLowerCase() : '';
        if (semantic && !['table', 'desk'].includes(semantic) || plane.orientation !== 'horizontal' && plane.orientation !== null && plane.orientation !== undefined) continue;
        if (!this.ids.has(plane)) this.ids.set(plane, 'surface-' + this.nextId++);
        ordered.push({ plane, semantic, id: this.ids.get(plane) });
      }
      ordered.sort((a, b) => Number(!a.semantic) - Number(!b.semantic) || Number(a.id.slice(8)) - Number(b.id.slice(8)));
      for (const { plane, semantic, id } of ordered) {
        if (this.candidates.length >= MAX_CANDIDATES) break;
        let pose;
        try { pose = frame.getPose(plane.planeSpace, referenceSpace); } catch (_) { continue; }
        const rawMatrix = pose?.transform?.matrix;
        if (!validRigidMatrix(rawMatrix) || rawMatrix[5] <= .98 || options.floor && !semantic && (rawMatrix[13] < .35 || rawMatrix[13] > 1.5)) continue;
        let raw;
        try { raw = Array.from(plane.polygon || []); } catch (_) { continue; }
        if (raw.length > MAX_VERTICES + 1) continue;
        const signature = raw.map(point => [point?.x, point?.y, point?.z].join(',')).join(';');
        let cached = this.geometry.get(plane);
        if (!cached || signature !== cached.signature) {
          const polygon = polygonData(raw);
          cached = { signature, polygon }; this.geometry.set(plane, cached);
        }
        if (!cached.polygon) continue;
        const polygon = cached.polygon.map(point => point.slice()), matrix = Array.from(rawMatrix), inverse = rigidInverse(matrix);
        const xs = polygon.map(point => point[0]), zs = polygon.map(point => point[1]);
        this.candidates.push({ id, plane, label: semantic === 'table' ? 'Table' : semantic === 'desk' ? 'Desk' : 'Surface', kind: semantic || 'surface',
          polygon, matrix, inverse, worldPolygon: polygon.map(([x, z]) => transformPoint(matrix, [x, 0, z])),
          width: Math.max(...xs) - Math.min(...xs), depth: Math.max(...zs) - Math.min(...zs) });
      }
      return this.candidates;
    }
    pick(ray, candidates = this.candidates, desiredScale = 1.2, viewerYaw = 0) { return pick(ray, candidates, desiredScale, viewerYaw); }
  }
  return Object.freeze({ Tracker, pick, transformPoint, rigidInverse, validRigidMatrix, footprintFits, fitScale,
    MIN_SCALE, MAX_SCALE, MARGIN, MAX_CANDIDATES, MAX_VERTICES });
});
