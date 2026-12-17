// xiaou-striker v2 — Armor controller for battle.training Season 3 (s3.0.1)
// BFS distance fields per objective (hello), contact memory + velocity, focus fire,
// lead, range-band positioning, artillery dodge, missile lock discipline, FF lane check.
const FP = 65536;
const FULL = 4096;
const DRAFT = ["missile", "mbt", "drone", "scout"];

let rules, map, side, W, H;
let fields = [];        // per-objective BFS distance field (in tiles, Int32, -1 = unreachable)
let objMeta = [];       // per-objective {x,y,weight,radius,centre}
let mem = {};           // enemy id -> {x,y,vx,vy,tick,kind,hpFrac}
let backUntil = {};     // unit id -> tick until which it reverses out of a block
let mineDropped = {};   // unit id -> true once it mined its objective
let lastHp = {};        // unit id -> hp last tick (engineer smoke trigger)

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) { return Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1); }
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function passableTile(tx, ty) {
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return false;
  return (rules.terrainSpeed[map.terrain[ty * W + tx]] ?? 0) > 0;
}
function bfsField(sx, sy) {
  const f = new Int32Array(W * H).fill(-1);
  const q = new Int32Array(W * H);
  let qh = 0, qt = 0;
  const s = sy * W + sx;
  f[s] = 0; q[qt++] = s;
  while (qh < qt) {
    const cur = q[qh++];
    const cx = cur % W, cy = (cur / W) | 0, d = f[cur] + 1;
    if (cx > 0 && f[cur - 1] < 0 && passableTile(cx - 1, cy)) { f[cur - 1] = d; q[qt++] = cur - 1; }
    if (cx < W - 1 && f[cur + 1] < 0 && passableTile(cx + 1, cy)) { f[cur + 1] = d; q[qt++] = cur + 1; }
    if (cy > 0 && f[cur - W] < 0 && passableTile(cx, cy - 1)) { f[cur - W] = d; q[qt++] = cur - W; }
    if (cy < H - 1 && f[cur + W] < 0 && passableTile(cx, cy + 1)) { f[cur + W] = d; q[qt++] = cur + W; }
  }
  return f;
}
// waypoint (FP coords) one step down the gradient of field fi from (x,y); null if at goal/unreachable
function gradientStep(fi, x, y) {
  const f = fields[fi];
  const tx = Math.floor(x / FP), ty = Math.floor(y / FP);
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return null;
  const cur = f[ty * W + tx];
  if (cur <= 0) return null;
  let bx = -1, by = -1, bd = cur;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (!dx && !dy) continue;
    const nx = tx + dx, ny = ty + dy;
    if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
    const v = f[ny * W + nx];
    if (v < 0 || v >= bd) continue;
    if (dx && dy && !(passableTile(tx + dx, ty) && passableTile(tx, ty + dy))) continue; // corner rule
    bd = v; bx = nx; by = ny;
  }
  if (bx < 0) return null;
  return [bx * FP + FP / 2, by * FP + FP / 2];
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    const cost = DRAFT.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && DRAFT.every(k => d.roster.includes(k)) ? DRAFT.slice() : undefined;
  },

  hello(h) {
    rules = h.rules; map = h.map; side = h.side;
    W = map.width; H = map.height;
    mem = {}; backUntil = {}; mineDropped = {}; lastHp = {};
    fields = []; objMeta = [];
    const cx = W / 2, cy = H / 2;
    for (const o of h.objectives) {
      const tx = Math.floor(o.x / FP), ty = Math.floor(o.y / FP);
      fields.push(bfsField(tx, ty));
      objMeta.push({ x: o.x, y: o.y, weight: o.weight, radius: o.radius, centre: Math.hypot(tx - cx, ty - cy) < 12 });
    }
  },

  tick(o) {
    const orders = [];
    const tick = o.tick;
    // --- update contact memory ---
    const seen = {};
    for (const c of o.contacts) {
      const m = mem[c.id];
      if (m && tick > m.tick) {
        const dt = tick - m.tick;
        m.vx = (c.x - m.x) / dt; m.vy = (c.y - m.y) / dt;
      }
      mem[c.id] = { x: c.x, y: c.y, vx: m ? m.vx : 0, vy: m ? m.vy : 0, tick, kind: c.kind, hpFrac: c.hpFrac };
      seen[c.id] = c;
    }
    // squad centroid (living ground units)
    let cx = 0, cy = 0, cn = 0;
    for (const u of o.units) if (u.alive) { cx += u.x; cy += u.y; cn++; }
    if (cn) { cx /= cn; cy /= cn; }
    // --- focus target: lowest hp, tie-break nearest to centroid ---
    let focus = null, fScore = Infinity;
    for (const c of o.contacts) {
      const s = (c.hpFrac / 65536) * 100 + dist(cx, cy, c.x, c.y) / FP * 0.15;
      if (s < fScore) { fScore = s; focus = c; }
    }
    // objective states by index
    const objs = o.objectives || [];

    for (const u of o.units) {
      if (!u.alive) continue;
      const spec = rules.units[u.kind];
      const order = { id: u.id };
      const isAir = !!spec.air;
      const gun = spec.gun;

      // nearest contact to this unit
      let near = null, nearD = Infinity;
      for (const c of o.contacts) { const d = dist(u.x, u.y, c.x, c.y); if (d < nearD) { nearD = d; near = c; } }

      // --- pick movement goal ---
      let goalField = -1, goalPoint = null, halt = false, retreatFrom = null;

      // artillery dodge overrides everything
      let dodge = null;
      if (!isAir && o.incoming) {
        for (const s of o.incoming) {
          if (s.ticks <= 35 && dist(u.x, u.y, s.x, s.y) < (3 + 1.6) * FP) { dodge = s; break; }
        }
      }

      // assigned objective
      let bestOi = -1, bestOv = -Infinity;
      for (let i = 0; i < objs.length; i++) {
        const ob = objs[i], meta = objMeta[i];
        if (!meta) continue;
        const dT = dist(u.x, u.y, ob.x, ob.y) / FP;
        if (ob.owner === side && ob.state === "held" && dT * FP > (ob.radius || meta.radius)) {
          // held by us and we are not on it: low priority but still a guard target for one unit
          continue;
        }
        let v = ob.weight / (1 + dT / 22);
        if (meta.centre && tick < (rules.centreOpensAt || 500)) v *= 0.2;
        if (u.kind === "apc") v *= 1 + ob.weight * 0.35;
        if (u.kind === "scout") v *= 1.15;
        if (v > bestOv) { bestOv = v; bestOi = i; }
      }
      const myObj = bestOi >= 0 ? objs[bestOi] : null;
      const onObj = myObj && dist(u.x, u.y, myObj.x, myObj.y) <= (myObj.radius || objMeta[bestOi].radius);

      if (dodge) {
        goalPoint = [u.x * 2 - dodge.x, u.y * 2 - dodge.y];
      } else if (u.kind === "drone") {
        // spotter: hover between centre and last known enemy, keep clear of anti-air
        let tx = cx, ty = cy;
        if (focus) { tx = focus.x; ty = focus.y; }
        else if (Object.keys(mem).length) { const m = mem[Object.keys(mem)[0]]; tx = m.x; ty = m.y; }
        else { tx = (side === 0 ? W - 8 : 8) * FP; ty = H * FP / 2; }
        goalPoint = [tx, ty];
        if (near && nearD < 21 * FP) retreatFrom = near;
      } else if (u.kind === "artillery") {
        if (near && nearD < gun.minRange * 1.3) retreatFrom = near;      // too close: fall back
        else if (!focus && myObj && !onObj) goalField = bestOi;          // creep up to support
        else halt = true;                                                // parked and firing
      } else if (u.kind === "missile") {
        const t = focus || near;
        if (t) {
          const d = dist(u.x, u.y, t.x, t.y);
          if (d < 19 * FP) retreatFrom = t;
          else if (d > 38 * FP) { goalPoint = [t.x, t.y]; }
          else halt = true;
        } else if (myObj && !onObj) goalField = bestOi;
        else halt = true;
      } else if (u.kind === "engineer") {
        if (myObj && !onObj) goalField = bestOi;
        else if (onObj) {
          halt = true;
          if (!mineDropped[u.id] && u.charges && u.charges.mine > 0) { order.ability = "mine"; mineDropped[u.id] = true; }
        }
        if (near && nearD < 13 * FP && lastHp[u.id] !== undefined && u.hp < lastHp[u.id] && u.charges && u.charges.smoke > 0) order.ability = "smoke";
      } else {
        // gun trucks: mbt / apc / scout
        const t = (u.kind === "scout") ? near : (focus || near);
        const desired = gun.maxRange * (u.kind === "mbt" ? 0.68 : u.kind === "apc" ? 0.72 : 0.8);
        if (t) {
          const d = dist(u.x, u.y, t.x, t.y);
          const enemyThreat = t.kind === "mbt" || t.kind === "missile";
          if (u.kind === "scout" && enemyThreat && d < 13 * FP) retreatFrom = t;
          else if (d > desired + 2 * FP) goalPoint = [t.x, t.y];
          else if (d < desired - 4 * FP && d < gun.maxRange) retreatFrom = t;
          else if (d <= gun.maxRange * 1.05) halt = true;
          else if (myObj && !onObj) goalField = bestOi;
          else halt = true;
        } else if (myObj) {
          if (onObj) halt = true; else goalField = bestOi;
        }
      }
      lastHp[u.id] = u.hp;

      // --- movement execution ---
      if (o.canMove && !halt) {
        let wp = null;
        if (retreatFrom) wp = [u.x * 2 - retreatFrom.x, u.y * 2 - retreatFrom.y];
        else if (goalPoint) wp = goalPoint;
        else if (goalField >= 0) wp = gradientStep(goalField, u.x, u.y);
        if (u.blocked && tick > (backUntil[u.id] || 0)) backUntil[u.id] = tick + 9;
        if (tick < (backUntil[u.id] || 0)) {
          order.throttle = -FP; order.steer = FP / 2;
        } else if (wp) {
          const want = angleTo(u.x, u.y, wp[0], wp[1]);
          const d = angDiff(u.heading, want);
          order.steer = Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP)));
          // drones fly straight at the point; ground units slow for sharp turns
          order.throttle = Math.abs(d) > 640 ? Math.round(FP * 0.25) : FP;
          if (retreatFrom && !isAir && Math.abs(d) > 512) { order.throttle = -Math.round(FP * 0.6); order.steer = 0; } // reverse out, keep front armour on
        }
      } else if (o.canMove && halt) {
        order.throttle = 0;
        // face the focus target / nearest threat for front armour
        const t = focus || near;
        if (t && u.kind !== "scout") {
          const want = angleTo(u.x, u.y, t.x, t.y);
          const d = angDiff(u.heading, want);
          order.steer = Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP)));
        }
      }

      // --- weapons ---
      const laneClear = (tx, ty, targetIsAir) => {
        if (targetIsAir) return true;
        for (const f of o.units) {
          if (!f.alive || f.id === u.id || rules.units[f.kind].air) continue;
          // distance from friendly centre to segment u->target
          const vx = tx - u.x, vy = ty - u.y;
          const L2 = vx * vx + vy * vy;
          if (!L2) continue;
          let t = ((f.x - u.x) * vx + (f.y - u.y) * vy) / L2;
          if (t < 0.08 || t > 0.98) continue;
          const px = u.x + vx * t, py = u.y + vy * t;
          if (dist(f.x, f.y, px, py) < 1.3 * FP) return false;
        }
        return true;
      };
      const leadPoint = (c) => {
        const m = mem[c.id];
        const dT = dist(u.x, u.y, c.x, c.y) / FP;
        const tof = gun.shellSpeed > 0 ? dT / (gun.shellSpeed / FP) : 0;
        return [Math.round(c.x + (m ? m.vx : 0) * tof), Math.round(c.y + (m ? m.vy : 0) * tof)];
      };

      if (u.kind === "missile") {
        const t = focus || near;
        if (t) {
          const d = dist(u.x, u.y, t.x, t.y);
          order.target = t.id;
          if (u.reload === 0 && u.ammo > 0 && u.lockTarget === t.id && u.lockTicks >= gun.lockTicks &&
              d >= gun.minRange && d <= gun.maxRange) order.fire = true;
        }
      } else if (gun.mode === "direct") {
        // target choice: focus, but MBT main gun cannot hurt drones; scouts prefer drones in range
        let t = focus;
        if (u.kind === "mbt" && t && t.kind === "drone") t = near && near.kind !== "drone" ? near : null;
        if (t) {
          const lp = leadPoint(t);
          order.aimAt = lp;
          const d = dist(u.x, u.y, t.x, t.y);
          const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, lp[0], lp[1]))) <= gun.aimTolerance;
          const hasAmmo = u.ammo === -1 || u.ammo > 0;
          // finite-ammo guns (MBT: 18 rounds) conserve: long shots only when halted/steady
          const steady = Math.abs(u.speed) < spec.maxSpeed * 0.25;
          const ammoOk = !hasAmmo ? false : (u.ammo === -1 || u.ammo > 6 || d < 16 * FP || steady);
          if (u.reload === 0 && aimed && d <= gun.maxRange && ammoOk && laneClear(lp[0], lp[1], t.kind === "drone")) order.fire = true;
        }
        // secondary MG (artillery / engineer handled below; apc has none)
      } else if (gun.mode === "indirect") {
        const t = focus || near;
        if (t && u.reload === 0 && (u.ammo === -1 || u.ammo > 0)) {
          const d = dist(u.x, u.y, t.x, t.y);
          if (d >= gun.minRange && d <= gun.maxRange) {
            // prefer slow/stationary or clustered targets
            const m = mem[t.id];
            const spd = m ? Math.hypot(m.vx, m.vy) : 0;
            let cluster = 0;
            for (const c of o.contacts) if (c.id !== t.id && dist(t.x, t.y, c.x, c.y) <= gun.splash) cluster++;
            if (spd < FP * 0.06 || cluster > 0 || t.kind === "artillery") {
              const tof = 40 + (d / FP) * 1; // 2 s + 0.05 s/tile = 40 + tiles ticks
              order.fire = [Math.round(t.x + (m ? m.vx : 0) * tof), Math.round(t.y + (m ? m.vy : 0) * tof)];
            }
          }
        }
        // secondary MG vs close threats / drones
        if (spec.secondary && near && u.reload2 === 0 && nearD <= spec.secondary.maxRange) {
          order.aimAt = [near.x, near.y];
          if (order.fire === undefined) order.fire = true;
        }
      } else if (gun.mode === "none") {
        // engineer MG fires straight ahead along the hull
        if (spec.secondary && near && u.reload2 === 0 && nearD <= spec.secondary.maxRange) {
          const aimed = Math.abs(angDiff(u.heading, angleTo(u.x, u.y, near.x, near.y))) <= spec.secondary.aimTolerance * 2;
          if (aimed) order.fire = true;
        } else if (u.kind === "engineer" && spec.secondary === undefined) {
          // engineer secondary lives on gun? no: engineer gun mode is direct MG per rules; handled above if direct
        }
      }
      // engineer main gun is a direct MG in the rules table
      if (u.kind === "engineer" && gun.mode === "direct" && near && u.reload === 0 && nearD <= gun.maxRange) {
        const aimed = Math.abs(angDiff(u.heading, angleTo(u.x, u.y, near.x, near.y))) <= gun.aimTolerance * 2;
        if (aimed) order.fire = true;
      }

      orders.push(order);
    }
    return { units: orders };
  },
};
