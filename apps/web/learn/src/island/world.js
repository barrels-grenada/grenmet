import * as T from "three";
const C = { sea: 0x1583a0, land: 0x4fa85f, hill: 0x2f8248, sand: 0xf3dda0, white: 0xffffff, ink: 0x15303a, mace: 0xc62b43, sun: 0xffc531, teal: 0x2ba7b8, brick: 0xb5573d, grey: 0x9fb4bb };
const calm = matchMedia("(prefers-reduced-motion:reduce)").matches;
const mat = (c, o) => new T.MeshLambertMaterial({ color: c, flatShading: true, ...o });
const mesh = (g, c, x = 0, y = 0, z = 0, o) => { const m = new T.Mesh(g, typeof c === "number" ? mat(c, o) : c); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; return m; };
const box = (w, h, d, c, x, y, z) => mesh(new T.BoxGeometry(w, h, d), c, x, y, z);
const group = (x, y, z, ...kids) => { const g = new T.Group(); g.position.set(x, y, z); g.add(...kids); return g; };
// Grenada's coastline, simplified from longitude and latitude.
const at = (lon, lat) => [(lon + 61.7) * 72, -(lat - 12.11) * 72];
const coast = [[-61.8, 12.0], [-61.76, 12.05], [-61.75, 12.1], [-61.735, 12.165], [-61.71, 12.195], [-61.645, 12.228], [-61.605, 12.215], [-61.6, 12.16], [-61.62, 12.12], [-61.615, 12.085], [-61.665, 12.02], [-61.72, 12.0], [-61.75, 12.01]].map((p) => at(...p));
export const LONDON = [40, -34];
export const NODES = { phone: [3.6, 1.1, -7], router: [1.2, 1.1, -5.2], modem: [-2.2, 1.1, -.8], exchange: [-3.1, 1.1, 2.6], landing: [-6.8, -.9, 5.6], server: [LONDON[0], 1.1, LONDON[1]] };

export function createWorld(canvas) {
  const r = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: "low-power" });
  r.setPixelRatio(Math.min(devicePixelRatio, 1.75)); r.shadowMap.enabled = true;
  const scene = new T.Scene(); scene.background = new T.Color(0xc3e7ee); scene.fog = new T.Fog(0xc3e7ee, 48, 115);
  const cam = new T.PerspectiveCamera(38, 1, .1, 200);
  scene.add(new T.HemisphereLight(0xffffff, 0x6da9a8, 2.1));
  const sun = new T.DirectionalLight(0xfff1d0, 2.4); sun.position.set(-12, 22, 10); sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16 }); sun.shadow.mapSize.set(1024, 1024); sun.shadow.bias = -.001; sun.shadow.normalBias = .04; scene.add(sun);
  const sea = mesh(new T.PlaneGeometry(300, 300), C.sea, 0, -.35, 0, { transparent: true, opacity: .5 }); sea.rotation.x = -Math.PI / 2; sea.castShadow = false; scene.add(sea);
  const bed = mesh(new T.PlaneGeometry(300, 300), 0x1a8fa8, 0, -3.2, 0); bed.rotation.x = -Math.PI / 2; scene.add(bed);

  const pops = [];
  const pop = (g) => { pops.push(g); scene.add(g); return g; };
  const island = (pts, depth, colour, y, grow = 1) => {
    const s = new T.Shape(pts.map(([x, z]) => new T.Vector2(x * grow, -z * grow)));
    const m = mesh(new T.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelSize: .15, bevelThickness: .12, bevelSegments: 1 }), colour, 0, y, 0);
    m.rotation.x = -Math.PI / 2; return m;
  };
  scene.add(island(coast, .6, C.sand, -.6, 1.06), island(coast, .7, C.land, 0));
  for (const [lon, lat, h, w] of [[-61.672, 12.163, 3.4, 2], [-61.69, 12.13, 2.5, 1.7], [-61.695, 12.1, 2.6, 1.7], [-61.665, 12.075, 2.1, 1.5], [-61.65, 12.13, 1.6, 1.4]]) {
    const [x, z] = at(lon, lat); pop(group(x, .8, z, mesh(new T.ConeGeometry(w, h, 7), C.hill, 0, h / 2, 0)));
  }
  const palm = (x, z, s = 1) => { const g = group(x, .8, z, mesh(new T.CylinderGeometry(.06, .1, 1.1, 5), 0x8a6240, 0, .55, 0)); for (let i = 0; i < 5; i++) { const l = box(.75, .05, .2, C.hill, .33, 0, 0), p = group(0, 1.1, 0, l); p.rotation.set(0, i * 1.257, -.35); g.add(p); } g.scale.setScalar(s); pop(g); };
  [[5.5, -5], [5.9, -2.6], [-2.5, -4.8], [5.4, .9], [1.6, 6], [-4.5, 6.6], [-1.8, 5.6], [2.8, 4.2], [-1.2, 2.4]].forEach(([x, z], i) => palm(x, z, .8 + (i % 3) * .15));
  const house = (x, z, c, roof, s = 1, rot = 0) => { const k = mesh(new T.ConeGeometry(1.02, .75, 4), roof, 0, 1.28, 0); k.rotation.y = Math.PI / 4; const g = group(x, .8, z, box(1.25, .9, 1.25, c, 0, .45, 0), k, box(.3, .55, .06, C.white, -.25, .3, .64), box(.28, .28, .06, C.ink, .3, .5, .64)); g.scale.setScalar(s); g.rotation.y = rot; return pop(g); };
  house(4.9, -7.2, C.sun, C.mace, 1, .2); house(5.4, -6, C.teal, C.white, .7); house(-3.9, 4.4, C.mace, C.white, .8); house(-4.6, 5.4, C.sun, C.teal, .7, .4); house(-2.2, 4.3, C.teal, C.mace, .7);
  // Gouyave nutmeg station and the Grenville relief office are mission buildings.
  const [gx, gz] = at(-61.722, 12.16), [vx, vz] = at(-61.628, 12.112);
  pop(group(gx, .8, gz, box(1.9, 1.1, 1.3, C.mace, 0, .55, 0), box(2.1, .16, 1.5, C.white, 0, 1.18, 0), box(.7, .7, .08, C.ink, 0, .35, .66)));
  pop(group(vx, .8, vz, box(1.6, 1.5, 1.4, C.white, 0, .75, 0), box(1.8, .2, 1.6, C.teal, 0, 1.58, 0), box(.2, .7, .06, C.mace, 0, .9, .73), box(.7, .2, .06, C.mace, 0, .9, .73)));
  // Market stall in St. George's.
  const [mx, mz] = [-.6, 5.1], legs = [[-.7, -.4], [.7, -.4], [-.7, .4], [.7, .4]].map(([x, z]) => box(.08, 1.3, .08, C.ink, x, .65, z));
  const awning = [0, 1, 2, 3, 4].map((i) => box(.36, .1, 1.2, i % 2 ? C.white : C.leaf || 0x23783f, -.72 + i * .36, 1.35, 0));
  pop(group(mx, .8, mz, ...legs, ...awning, box(1.5, .5, .5, 0x8a6240, 0, .25, .2), mesh(new T.SphereGeometry(.13, 7, 5), C.sun, -.4, .6, .2), mesh(new T.SphereGeometry(.13, 7, 5), C.mace, 0, .6, .2), mesh(new T.SphereGeometry(.13, 7, 5), C.hill, .4, .6, .2)));
  // The computer lab, on the south-east side.
  const [qx, qz] = [4.1, 2.9];
  pop(group(qx, .8, qz, box(2.1, 1, 1.3, C.white, 0, .5, 0), box(2.3, .16, 1.5, 0x0d6c82, 0, 1.08, 0), box(.9, .62, .5, C.ink, 0, 1.5, 0), box(.76, .48, .06, C.sun, 0, 1.52, .26), box(.4, .62, .06, C.ink, -.6, .32, .66), box(.7, .36, .06, C.teal, .4, .55, .66)));
  // Oversized network pieces, like tokens on a board.
  const N = NODES, tok = {};
  tok.phone = pop(group(...N.phone, box(.75, 1.4, .14, C.ink, 0, .75, 0), box(.63, 1.12, .04, C.sun, 0, .78, .08)));
  tok.router = pop(group(...N.router, box(1.4, .32, .85, C.white, 0, .16, 0), box(.07, .95, .07, C.ink, -.5, .75, -.3), box(.07, .95, .07, C.ink, .5, .75, -.3), box(.1, .08, .04, C.leaf || 0x23a04f, -.3, .17, .44), box(.1, .08, .04, C.sun, -.1, .17, .44)));
  tok.modem = pop(group(...N.modem, box(.6, 1.1, .8, C.ink, 0, .55, 0), box(.08, .5, .04, C.sun, -.12, .6, .42), box(.08, .3, .04, C.mace, .1, .5, .42)));
  const mast = mesh(new T.ConeGeometry(.45, 3, 4, 1, true), new T.MeshLambertMaterial({ color: C.mace, wireframe: true }), .7, 1.7, -.2);
  tok.exchange = pop(group(...N.exchange, box(1.3, .9, 1.1, C.white, -.2, .45, 0), box(1.4, .12, 1.2, C.mace, -.2, .95, 0), mast, mesh(new T.SphereGeometry(.14, 8, 6), C.sun, .7, 3.2, -.2)));
  const [lx, lz] = LONDON, blob = Array.from({ length: 11 }, (_, i) => { const a = i / 11 * 6.283, q = 7 + (i % 3); return [Math.cos(a) * q, Math.sin(a) * q]; });
  const uk = island(blob, .9, 0x7fb36b, -.2); uk.position.set(lx, -.2, lz); scene.add(uk);
  pop(group(lx - 3.4, .8, lz + 1, box(1, 4.6, 1, 0xc9a35d, 0, 2.3, 0), box(1.15, 1.1, 1.15, 0xdcbc7c, 0, 4.6, 0), mesh(new T.ConeGeometry(.8, 1.4, 4), C.ink, 0, 5.8, 0), mesh(new T.CylinderGeometry(.4, .4, 1.2, 14).rotateX(Math.PI / 2), C.white, 0, 4.6, 0)));
  house(lx + 3, lz - 2, C.brick, C.ink, 1.3); house(lx + 4, lz + 1.6, C.brick, C.grey, 1.1); house(lx - 3, lz - 3, C.brick, C.ink, 1.2);
  tok.server = pop(group(...N.server, box(1.5, 2.4, 1.2, C.ink, 0, 1.2, 0), ...[.5, 1, 1.5, 2].flatMap((y) => [box(1.2, .12, .04, C.grey, 0, y, .62), box(.12, .12, .05, C.sun, .45, y + .2, .62)])));

  const V = (a, up = 0) => new T.Vector3(a[0], a[1] + up, a[2]);
  const cable = new T.CatmullRomCurve3([V(N.exchange, .2), new T.Vector3(-5.8, .4, 4.6), V(N.landing), new T.Vector3(-3, -.8, 12), new T.Vector3(14, -.9, 6), new T.Vector3(26, -.9, -14), new T.Vector3(lx - 3, -.8, lz + 11), new T.Vector3(lx, .9, lz + 6), V(N.server, .3)]);
  scene.add(mesh(new T.TubeGeometry(cable, 140, .15, 6), new T.MeshBasicMaterial({ color: C.sun })));
  const arc = (a, b) => new T.QuadraticBezierCurve3(V(a, 1), V(a, 1).lerp(V(b, 1), .5).add(new T.Vector3(0, 2, 0)), V(b, 1));
  const paths = { router: arc(N.phone, N.router), modem: arc(N.router, N.modem), exchange: arc(N.modem, N.exchange), server: cable };
  const packet = group(0, 0, 0, box(.85, .62, .1, C.white, 0, 0, 0), box(.7, .44, .04, 0xffb3a1, 0, .02, .06), mesh(new T.ConeGeometry(.17, .24, 3), C.hill, -.12, -.07, .09), mesh(new T.CircleGeometry(.08, 12), C.sun, .2, .12, .09));
  packet.visible = false; scene.add(packet);
  const ring = mesh(new T.TorusGeometry(1.25, .07, 6, 36), new T.MeshBasicMaterial({ color: C.mace })); ring.rotation.x = Math.PI / 2; ring.castShadow = false; ring.visible = false; scene.add(ring);

  const now = { az: .5, el: .85, d: 42, t: new T.Vector3(0, 0, 0) }, goal = { az: .22, el: .8, d: 32, t: new T.Vector3(0, .5, 0) };
  let on = true, fly = null, follow = false, start = 0, last = 0, drag = null, free = [0, 0, 1, 1], w0 = 0, h0 = 0;
  const layout = () => {
    const w = w0 = innerWidth, h = h0 = innerHeight, phone = w <= 760; r.setSize(w, h, false); cam.aspect = w / h;
    const pw = phone ? 0 : Math.min(430, w * .44) + 16, ph = phone ? h * .56 : 0;
    free = [0, 0, w - pw, h - ph]; cam.setViewOffset(w, h, pw / 2, ph / 2, w, h); cam.updateProjectionMatrix();
  };
  addEventListener("resize", layout); layout();
  const zoom = () => Math.max(1, 1.05 * Math.min(1.75, 760 / Math.max(320, Math.min(free[2], free[3] * 1.25))));
  canvas.addEventListener("pointerdown", (e) => { drag = guest ? null : [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener("pointermove", (e) => { if (!drag) return; goal.az -= (e.clientX - drag[0]) * .006; goal.el = Math.min(1.35, Math.max(.3, goal.el + (e.clientY - drag[1]) * .004)); drag = [e.clientX, e.clientY]; });
  for (const n of ["pointerup", "pointercancel"]) canvas.addEventListener(n, () => { drag = null; });
  const pins = []; let guest = null;
  const p = new T.Vector3();
  function frame(ms) {
    requestAnimationFrame(frame); if (!on || document.hidden) { last = ms; return; }
    start ||= ms; const dt = Math.min(.05, (ms - last) / 1000); last = ms;
    if (guest) { if (w0 !== innerWidth || h0 !== innerHeight) layout(); if (guest.frame(dt)) r.render(guest.scene, guest.cam); return; }
    pops.forEach((g, i) => { const k = calm ? 1 : Math.min(1, Math.max(0, (ms - start - i * 28) / 520)), b = 1 + 2.2 * (k - 1) ** 3 + 1.2 * (k - 1) ** 2; g.userData.s ??= g.scale.x; g.scale.y = Math.max(.001, b) * g.userData.s; });
    if (fly) {
      fly.k = Math.min(1, fly.k + dt / (calm ? .01 : fly.secs)); const e = fly.k < .5 ? 2 * fly.k ** 2 : 1 - (-2 * fly.k + 2) ** 2 / 2;
      fly.path.getPointAt(fly.back ? Math.sin(fly.k * Math.PI) * .3 : e, packet.position); packet.position.y = Math.max(packet.position.y, .45); if (follow) { goal.t.copy(packet.position); now.t.lerp(packet.position, Math.min(1, dt * 4)); }
      if (fly.k >= 1) { const f = fly; fly = null; f.done?.(); }
    }
    const f = calm ? 1 : 1 - Math.exp(-dt * 3.2);
    now.az += (goal.az - now.az) * f; now.el += (goal.el - now.el) * f; now.d += (goal.d * zoom() - now.d) * f; now.t.lerp(goal.t, f);
    cam.position.set(now.t.x + Math.sin(now.az) * Math.cos(now.el) * now.d, now.t.y + Math.sin(now.el) * now.d, now.t.z + Math.cos(now.az) * Math.cos(now.el) * now.d); cam.lookAt(now.t);
    sun.position.set(now.t.x - 12, 22, now.t.z + 10); sun.target.position.copy(now.t); sun.target.updateMatrixWorld();
    packet.rotation.y = now.az;
    for (const q of pins) { p.set(...q.pos).project(cam); const w = q.el.offsetWidth, x = Math.min(free[2] - w - 8, Math.max(8, (p.x + 1) / 2 * innerWidth - w / 2)); q.el.style.transform = `translate(${x}px,${Math.max(66, (1 - p.y) / 2 * innerHeight - 50)}px)`; }
    r.render(scene, cam);
  }
  requestAnimationFrame(frame);
  const VIEW = { phone: -2.5, router: -2.3, modem: -1.5, exchange: -.9, server: .35 };
  const mark = (id) => { ring.visible = !!id; if (id) ring.position.set(N[id][0], N[id][1] - .12, N[id][2]); };
  return {
    pins, pinSpots: { net: [N.phone[0], 3, N.phone[2]], trace: [gx, 2.8, gz], sheet: [vx, 3.2, vz], repair: [mx, 2.7, mz], lab: [qx, 3, qz] },
    run: (v) => { on = v; },
    /** Shows another room on the same canvas, or the island again. */
    visit(g) { if (g === guest) return; guest?.leave(); guest = g; g?.enter(); },
    home() { fly = null; follow = false; packet.visible = false; mark(); Object.assign(goal, { az: .22, el: .8, d: 32 }); goal.t.set(0, .5, 0); },
    place(id) { packet.visible = true; packet.position.copy(V(N[id], 2)); mark(id); follow = true; Object.assign(goal, { az: VIEW[id], el: .5, d: 12 }); goal.t.copy(V(N[id], .8)); },
    send(id) { packet.visible = true; follow = true; goal.d = id === "server" ? 17 : 13; goal.el = id === "server" ? .8 : .6; goal.az = VIEW[id]; mark(); return new Promise((done) => { fly = { path: paths[id], k: 0, secs: id === "server" ? 6 : 1.8, done: () => { mark(id); goal.t.copy(V(N[id], 1)); packet.position.copy(V(N[id], id === "server" ? 3.2 : 2)); done(); } }; }); },
    bounce(id) { if (paths[id]) { follow = false; const from = packet.position.clone(); fly = { path: paths[id], k: 0, secs: .9, back: true, done: () => { packet.position.copy(from); follow = true; } }; } },
  };
}
