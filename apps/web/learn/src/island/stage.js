// The lab room: one table, five machines, one camera. It borrows the island's canvas and renderer.
import { T, C, mesh, slab } from "./kit.js";
import { tower, cpu, memory } from "./machines-a.js";
import { disk, printer } from "./machines-b.js";
const MAKE = { tower, cpu, memory, disk, printer };
const SPOT = { tower: [-4.4, -4.6], printer: [4.4, -4.6], cpu: [-7.4, 3.2], memory: [0, 3.2], disk: [7.4, 3.2] };
const calm = matchMedia("(prefers-reduced-motion:reduce)").matches;

export function createStage(canvas, tagBox) {
  const scene = new T.Scene(); scene.background = new T.Color(0x1c4552);
  const cam = new T.PerspectiveCamera(30, 1, .1, 160), hemi = new T.HemisphereLight(0xffffff, 0x5d8791, 1.75), key = new T.DirectionalLight(0xfff3dc, 2.1), fill = new T.DirectionalLight(0xbfe9f2, .55);
  key.castShadow = true; Object.assign(key.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 1, far: 40 }); key.shadow.mapSize.set(1024, 1024); key.shadow.bias = -.0006; key.shadow.normalBias = .03; scene.add(hemi, key, key.target, fill); fill.position.set(8, 4, 10);
  const top = slab(25, .5, 17, C.wood, 0, -.25, -.4, .2), floor = mesh(new T.PlaneGeometry(160, 160).rotateX(-Math.PI / 2), 0x173a45, 0, -7, 0); scene.add(top, floor); for (const x of [-11, 11]) for (const z of [-7, 6]) scene.add(slab(.7, 6.6, .7, 0x9c7345, x, -3.7, z));
  const rigs = {}; for (const id in MAKE) { const m = MAKE[id](); m.root.position.set(SPOT[id][0], 0, SPOT[id][1]); m.s = 1; scene.add(m.root); rigs[id] = m; }
  const now = { az: .3, el: .6, r: 14, t: new T.Vector3(0, .5, -.5) }, goal = { az: .1, el: .62, r: 11.5, t: new T.Vector3(0, .5, -.5) }, user = { az: 0, el: 0, zoom: 1 };
  let active = null, live = false, area = [0, 0, 1, 1], tags = [], bump = null, light = 1, moved = false, from = [0, 0], dirty = true, shownPose = ""; const held = new Map();
  const layout = () => {
    const w = innerWidth, h = innerHeight, phone = w <= 760; cam.aspect = w / h;
    area = [8, phone ? 58 : 66, w - (phone ? 8 : Math.min(430, w * .44) + 24), phone ? h - document.querySelector("#panel").offsetHeight - 6 : h - 12];
    cam.setViewOffset(w, h, w / 2 - (area[0] + area[2]) / 2, h / 2 - (area[1] + area[3]) / 2, w, h); cam.updateProjectionMatrix(); dirty = true;
  };
  addEventListener("resize", () => live && layout());
  // Drag to turn, pinch or scroll to zoom, tap to ask what a part is.
  const spread = () => { const [a, b] = [...held.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]); };
  canvas.addEventListener("pointerdown", (e) => { if (!live) return; held.set(e.pointerId, [e.clientX, e.clientY]); from = [e.clientX, e.clientY]; moved = held.size > 1; });
  canvas.addEventListener("pointermove", (e) => {
    const p = held.get(e.pointerId); if (!live || !p) return; const was = held.size > 1 ? spread() : 0, dx = e.clientX - p[0], dy = e.clientY - p[1]; held.set(e.pointerId, [e.clientX, e.clientY]); moved ||= Math.hypot(e.clientX - from[0], e.clientY - from[1]) > (e.pointerType === "mouse" ? 5 : 11);
    if (held.size > 1) user.zoom = Math.min(1.7, Math.max(.45, user.zoom * was / Math.max(20, spread()))); else if (moved) { user.az -= dx * .007; user.el = Math.min(1.45 - goal.el, Math.max(.06 - goal.el, user.el + dy * .005)); }
  });
  const drop = (e) => { const had = held.delete(e.pointerId); if (live && had && e.type === "pointerup" && !moved) hit(e.clientX, e.clientY); }; for (const n of ["pointerup", "pointercancel"]) canvas.addEventListener(n, drop);
  canvas.addEventListener("wheel", (e) => { if (live) { e.preventDefault(); user.zoom = Math.min(1.7, Math.max(.45, user.zoom * Math.exp(e.deltaY * .001))); } }, { passive: false });
  const ray = new T.Raycaster(), shown = (o) => { for (; o; o = o.parent) if (!o.visible) return false; return true; };
  function hit(x, y) {
    ray.setFromCamera(new T.Vector2(x / innerWidth * 2 - 1, 1 - y / innerHeight * 2), cam);
    for (const { object } of ray.intersectObjects(active ? [rigs[active].root] : Object.values(rigs).map((m) => m.root), true)) {
      if (!shown(object) || object.material.opacity < .3) continue; let o = object; if (!active) { while (o.parent !== scene) o = o.parent; return api.onpick?.(Object.keys(rigs).find((id) => rigs[id].root === o)); }
      while (o && !o.userData.part) o = o.parent; if (o) return api.onpick?.(o.userData.part);
    }
  }
  const v = new T.Vector3(), hull = new T.Box3(), lines = document.createElementNS("http://www.w3.org/2000/svg", "svg"); tagBox.append(lines);
  const place = () => {
    // Labels sit just outside their part, to the left or right, and push each other apart.
    const [x0, y0, x1, y1] = area, mid = (x0 + x1) / 2, sides = [[], []];
    for (const g of tags) { const o = g.anchor || rigs[active].anchors[g.id]; g.gone = !shown(o); g.el.style.visibility = g.gone ? "hidden" : ""; if (g.gone) continue; hull.setFromObject(o); g.lo = 1e9; g.hi = -1e9;
      for (let i = 0; i < 8; i++) { v.set(hull[i & 1 ? "max" : "min"].x, hull[i & 2 ? "max" : "min"].y, hull[i & 4 ? "max" : "min"].z).project(cam); const x = (v.x + 1) / 2 * innerWidth; g.lo = Math.min(g.lo, x); g.hi = Math.max(g.hi, x); }
      hull.getCenter(v).project(cam); g.ax = (v.x + 1) / 2 * innerWidth; g.ay = (1 - v.y) / 2 * innerHeight; g.w = g.el.offsetWidth; g.h = g.el.offsetHeight; sides[+(g.right || g.ax > mid)].push(g); }
    sides.forEach((list, right) => {
      list.sort((a, b) => a.ay - b.ay); let y = y0;
      for (const g of list) { g.x = right ? Math.min(x1 - g.w, g.hi + 14) : Math.max(x0, g.lo - 14 - g.w); g.y = Math.max(y, Math.min(y1 - g.h, g.ay - g.h / 2 - 26)); y = g.y + g.h + 5; }
      let end = y1; for (const g of [...list].reverse()) { g.y = Math.min(g.y, end - g.h); end = g.y - 5; }
    });
    lines.innerHTML = tags.filter((g) => !g.gone).map((g) => `<line x1="${g.x + (g.ax > g.x + g.w / 2 ? g.w - 6 : 6)}" y1="${g.y + g.h / 2}" x2="${g.ax}" y2="${g.ay}"/><circle cx="${g.ax}" cy="${g.ay}" r="4"/>`).join("");
    for (const g of tags) if (!g.gone) g.el.style.transform = `translate(${g.x}px,${g.y}px)`;
  };
  const api = {
    scene, cam, rigs, onpick: null, ontick: null,
    enter() { live = true; layout(); }, leave() { live = false; active = null; api.tag([]); api.onpick = api.ontick = null; held.clear(); }, relayout: layout,
    focus(id) { active = id; user.az = user.el = 0; user.zoom = 1; if (!id) { Object.assign(goal, { az: .06, el: .68, r: 11 }); goal.t.set(0, .4, -.9); if (calm) snap(); } },
    /** Aims the camera: turn, height, radius that must fit, then the point to look at. */
    look([az, el, r, x, y, z]) { Object.assign(goal, { az, el, r }); goal.t.set(SPOT[active][0] + x, y, SPOT[active][1] + z); user.az = user.el = 0; user.zoom = 1; if (calm) snap(); },
    pose(t, hold, ctx) { const key = [active, t, hold, ctx.word, ctx.saved, ctx.file].join(); if (key === shownPose) return; shownPose = key; dirty = true; light = rigs[active].pose(t, hold, ctx) ?? 1; },
    rest(id, t, ctx) { shownPose = ""; dirty = true; light = 1; rigs[id].pose(t, 0, ctx); },
    tag(list) { dirty = true; tags.forEach((g) => g.el.remove()); tags = list.map((g) => { const el = document.createElement("div"); el.className = "tag " + (g.tone || ""); el.innerHTML = g.html; tagBox.append(el); return { ...g, el }; }); lines.innerHTML = ""; },
    /** A right answer hops, a wrong one shakes. */
    react(id, good) { const o = rigs[active].anchors[id]; if (o && !calm) bump = { o, good, k: 0, from: o.position.clone() }; },
    /** Moves everything on by dt. Returns false when nothing changed, so that a still picture costs no battery. */
    frame(dt) {
      for (const id in rigs) { const m = rigs[id], want = !active || active === id ? 1 : 0; if (m.s === want) continue; dirty = true; m.s += (want - m.s) * (calm ? 1 : 1 - Math.exp(-dt * 7)); if (Math.abs(want - m.s) < .004) m.s = want; m.root.scale.setScalar(Math.max(.001, m.s)); m.root.visible = m.s > .01; }
      if (bump) { dirty = true; bump.o.position.copy(bump.from); } api.ontick?.(dt);
      if (bump) { bump.from.copy(bump.o.position); bump.k += dt / .5; const k = bump.k; if (k >= 1) bump = null; else if (bump.good) bump.o.position.y += Math.sin(k * Math.PI) * .25; else bump.o.position.x += Math.sin(k * 26) * .05 * (1 - k); }
      const far = Math.abs(goal.az + user.az - now.az) + Math.abs(goal.el + user.el - now.el) + Math.abs(goal.r * user.zoom - now.r) + goal.t.distanceTo(now.t);
      if (!dirty && far < .0008) return false; dirty = false;
      const f = calm ? 1 : 1 - Math.exp(-dt * 4.5), [x0, y0, x1, y1] = area; now.az += (goal.az + user.az - now.az) * f; now.el += (goal.el + user.el - now.el) * f; now.r += (goal.r * user.zoom - now.r) * f; now.t.lerp(goal.t, f);
      const d = now.r / Math.sin(cam.fov / 2 * Math.PI / 180) * innerHeight / Math.max(120, Math.min(x1 - x0, y1 - y0));
      cam.position.set(now.t.x + Math.sin(now.az) * Math.cos(now.el) * d, now.t.y + Math.sin(now.el) * d, now.t.z + Math.cos(now.az) * Math.cos(now.el) * d); cam.lookAt(now.t); cam.updateMatrixWorld();
      hemi.intensity = 1.75 * light; key.intensity = 2.1 * light; fill.intensity = .55 * light; key.position.set(now.t.x - 5, 13, now.t.z + 8); key.target.position.copy(now.t); const wide = active ? 7 : 14; if (key.shadow.camera.right !== wide) { Object.assign(key.shadow.camera, { left: -wide, right: wide, top: wide, bottom: -wide }); key.shadow.camera.updateProjectionMatrix(); }
      if (tags.length) place(); return true;
    },
  };
  const snap = () => { Object.assign(now, { az: goal.az, el: goal.el, r: goal.r }); now.t.copy(goal.t); };
  return api;
}
