// The hard disk and the laser printer.
import { T, C, clamp, ease, on, lin, blip, mix3, put, hop, steel, matte, glow, mesh, slab, block, rod, group, part, fade, plate, sketch, write, swarm, noise } from "./kit.js";
const PI = Math.PI, TAU = PI * 2;

/* ---------- the hard disk ---------- */
export const FILES = [{ name: "Homework", c: C.teal, r: 1.24, from: .3 }, { name: "Song", c: C.sun, r: .98, from: 2.5 }, { name: "Photo", c: C.mace, r: .72, from: 4.4 }];
export function disk() {
  const O = [-.7, 0], P = [1.55, .98], R = 1.45, L = 2.05, ARC = 1.15, dist = Math.hypot(P[0] - O[0], P[1] - O[1]), Y = .72;
  const shake = group(), tray = part("case", slab(4.7, .3, 3.4, C.slate, 0, .15, 0, .12), slab(4.7, .94, .12, C.slate, 0, .53, -1.64), slab(4.7, .94, .12, C.slate, 0, .53, 1.64), slab(.12, .94, 3.3, C.slate, -2.29, .53, 0), slab(.12, .94, 3.3, C.slate, 2.29, .53, 0));
  const lid = part("lid", slab(4.7, .08, 3.4, steel(), 0, 0, 0, .06), mesh(new T.RingGeometry(1.2, 1.32, 48).rotateX(-PI / 2), C.grey, O[0], .045, 0), ...[[-2.1, -1.5], [2.1, -1.5], [-2.1, 1.5], [2.1, 1.5]].map(([x, z]) => rod(.09, .03, C.ink, "y", x, .05, z, 6)));
  const lt = plate(1.5, .5, "HARD DISK", { flat: true, back: "#c3d0d5" }); lt.position.set(.95, .05, .9); lid.add(lt);
  const mirror = steel(0xe7f1f4), spin = part("platter", rod(R, .05, mirror, "y", 0, Y, 0, 72), rod(R, .05, mirror, "y", 0, Y - .24, 0, 72), rod(.36, .14, steel(0xb9c6cb), "y", 0, Y + .05, 0)); for (let i = 0; i < 6; i++) spin.add(rod(.035, .02, C.ink, "y", Math.cos(i / 6 * TAU) * .24, Y + .125, Math.sin(i / 6 * TAU) * .24, 8));
  spin.position.set(O[0], 0, O[1]);
  for (let i = 0; i < 9; i++) { const r = .5 + i * .11; spin.add(mesh(new T.RingGeometry(r, r + .008, 72).rotateX(-PI / 2), glow(0x8fa3ab), 0, Y + .028, 0)); }
  // A file is a run of tiny spots on one track, each magnetised one way or the other.
  FILES.forEach((f) => { const n = 18; for (let i = 0; i < n; i++) { const c = new T.Color(f.c); if (noise(i, f.r * 9) > .5) c.multiplyScalar(.45); const m = mesh(new T.RingGeometry(f.r - .075, f.r + .075, 3, 1, f.from + i * ARC / n, ARC / n * .9).rotateX(-PI / 2), glow(c.getHex()), 0, Y + .031, 0); m.castShadow = false; spin.add(m); } });
  const scratch = mesh(new T.RingGeometry(.96, 1, 40, 1, 0, 1.4).rotateX(-PI / 2), glow(0x1b2a30), 0, Y + .034, 0); spin.add(scratch);
  const armAt = (r) => Math.acos((L * L + dist * dist - r * r) / (2 * L * dist)), beta = Math.atan2(-(O[1] - P[1]), O[0] - P[0]);
  const mk = (y, id) => { const g = part(id, slab(1.5, .05, .2, steel(0xd6e0e4), .75, y, 0, .02), slab(.55, .04, .12, steel(0xd6e0e4), 1.72, y, 0, .02)); return g; };
  const arm = group(mk(Y + .13, "arm"), mk(Y - .11, "arm"), part("arm", rod(.24, .5, steel(), "y", 0, Y - .1, 0), slab(.55, .2, .7, C.gold, -.42, Y - .05, 0))), tip = part("head", slab(.16, .06, .16, C.ink, L, Y + .09, 0, .02), slab(.2, .03, .1, C.mace, L, Y + .13, 0, .01)); arm.add(tip); arm.position.set(P[0], 0, P[1]);
  const magnet = part("arm", slab(.95, .5, .9, C.ink, 1.78, .5, 1.12)); magnet.position.set(.12, -.05, -.02);
  const digits = [...Array(14)].map((_, i) => { const s = sketch(64, 64, (x, w, h, v) => { x.clearRect(0, 0, w, h); x.fillStyle = "#ffc531"; x.beginPath(); x.arc(32, 32, 31, 0, 7); x.fill(); write(x, v, 32, 32, 46, 60); }); s.redraw("v", noise(i, 8) > .5 ? "1" : "0"); const m = new T.Sprite(new T.SpriteMaterial({ map: s.tex, depthTest: false })); m.scale.setScalar(.3); return m; });
  const reels = [-1.75, 1.75].map((x) => { const g = group(rod(.42, .12, C.ink, "y"), rod(.34, .14, 0x7a5a3a, "y"), ...[0, 1, 2].map((i) => { const s = block(.1, .16, .5, C.white, 0, 0, 0); s.rotation.y = i * PI / 3; return s; })); g.position.set(x, .3, 2.75); return g; });
  const strip = block(3.5, .22, .03, 0x7a5a3a, 0, .3, 2.34), marks = FILES.map((f) => block(.62, .225, .04, f.c, 0, .3, 2.342)), eye = slab(.22, .4, .22, C.ink, 0, .32, 2.52), pointer = slab(.12, .12, .06, C.mace, 0, .56, 2.4), tape = part("tape", slab(4.7, .14, 1.05, C.slate, 0, .08, 2.7), strip, ...marks, ...reels, eye, pointer);
  shake.add(tray, spin, arm, magnet, lid); const root = group(shake, ...digits, tape), top = new T.Vector3();
  const headAngle = (r) => { const a = beta + armAt(r) * 1, hx = P[0] + Math.cos(a) * L, hz = P[1] - Math.sin(a) * L; return { a, u: Math.atan2(-(hz - O[1]), hx - O[0]), hx, hz }; };
  const pose = (t, hold, ctx) => {
    const f = FILES[ctx.file], other = ctx.file === 2 ? 1 : 2, g = FILES[other], h = headAngle(f.r), h2 = headAngle(g.r), park = beta + armAt(1.62);
    const up = on(t, 0, .85); lid.position.set(0, 1.03 + up * 2, -up * 1.6); lid.rotation.x = -up * .5; fade(lid, 1 - lin(t, .55, .95));
    // Spin. Step 4 must end with the start of the file under the head, and step 5 passes it beneath.
    const a2 = 5 * PI; let a3 = h.u - (f.from + ARC); while (a3 < a2 + PI * .9) a3 += TAU; const a4 = a3 + ARC;
    let spun = t < 1 ? 0 : t < 2 ? 3 * PI * (t - 1) ** 2 : t < 3 ? 3 * PI + TAU * (t - 2) : t < 4 ? a2 + (a3 - a2) * lin(t, 3, 3.9) : t < 5 ? a3 + ARC * lin(t, 4.05, 4.9) : a4 + (t - 5) * 5 * PI;
    if (t >= 2 && t <= 3 || t >= 6) spun += hold * 4; spin.rotation.y = spun;
    const jolt = blip(t, 6.15, 6.75), wob = jolt * Math.sin(t * 90);
    let a = park + (h.a - park) * on(t, 2.1, 2.75); if (t > 5) a = h.a + (h2.a - h.a) * on(t, 5.05, 5.25); arm.rotation.y = a + wob * .02;
    arm.rotation.z = 0; tip.position.y = -.045 * lin(t, 6.3, 6.4); shake.position.set(wob * .07, jolt * .12 * Math.abs(Math.sin(t * 60)), 0); shake.rotation.z = wob * .015;
    scratch.visible = t > 6.35; scratch.scale.set(g.r / .98, 1, g.r / .98); scratch.rotation.y = h2.u - (a4 + 1.35 * 5 * PI) - 1.4;
    // Zeros and ones leave the head.
    digits.forEach((d, i) => { const k = lin(t, 4.1 + i * .055, 4.38 + i * .055); d.visible = k > 0 && k < 1; if (d.visible) { hop(d, [h.hx, Y + .2, h.hz], [2.1, 2.3, -.9], k, .3); d.scale.setScalar(.14 + .2 * Math.sin(PI * Math.min(1, k * 1.5 + .1))); } });
    // The tape has to pass every earlier file to reach the same one.
    fade(tape, t > 5 ? 1 - lin(t, 6, 6.15) : 0); const wound = lin(t, 5.05, 5.95) * (.95 + other * 1.05); marks.forEach((m, i) => { const x = -.95 - i * 1.05 + wound, e = Math.min(1.68 - Math.abs(x), .31); m.visible = e > -.31; const w = Math.min(.62, Math.max(.01, e + .31)); m.scale.x = w / .62; m.position.x = x - Math.sign(x) * (.62 - w) / 2; }); reels.forEach((r) => { r.rotation.y = -wound * 2.4; });
  };
  return { root, pose, anchors: { case: tray, lid, platter: spin, arm: magnet, head: tip, tape } };
}

/* ---------- the laser printer ---------- */
export function printer() {
  const Z = 2.1, R = .5, D = [0, 1.65], rad = (d) => d * PI / 180, aC = rad(60), aL = rad(118), aT = rad(190), aP = rad(270), W0 = .96;
  // The drum turns anticlockwise. `r` is how far it has turned; f1 and f2 are the front and back of the word on it.
  const r2 = 2.45, f1 = aL - r2, f2 = f1 - W0;
  const plastic = 0xdfe8ea, back = part("body", slab(5.3, 3.02, .1, 0x54707b, 0, 1.55, -1.3), slab(5.3, .1, 2.7, plastic, 0, .06, 0));
  const shell = part("body", slab(3.7, .08, 2.7, plastic, -.8, 2.97, 0), slab(.1, 2.95, 2.7, plastic, -2.62, 1.52, 0), slab(.1, 2.3, 2.7, plastic, 2.62, 1.2, 0));
  const front = part("body", slab(5.34, 3.02, .1, plastic, 0, 1.53, 1.32), slab(3.4, .5, .06, C.slate, -.2, .42, 1.38), slab(1.1, .06, .1, C.ink, -.2, .5, 1.42), slab(.5, .22, .05, C.ink, 1.9, 2.5, 1.38), mesh(new T.SphereGeometry(.06, 10, 8), glow(C.leaf), 1.4, 2.5, 1.4));
  const tray = part("tray", slab(3.7, .06, Z + .2, C.slate, -.1, .17, 0), slab(3.3, .12, Z, C.white, -.25, .26, 0, .01)), pick = part("tray", rod(.16, 1.2, C.slate, "z", -1.35, .54, 0));
  const skin = sketch(1024, 256, paintDrum), drumMat = new T.MeshLambertMaterial({ map: skin.tex }), dg = new T.CylinderGeometry(R, R, Z, 64).rotateX(PI / 2), drum = part("drum", new T.Mesh(dg, [drumMat, matte(C.slate), matte(C.slate)]), rod(.09, Z + .5, steel(), "z")); put(drum, [...D, 0]);
  const roller = (id, ang, d, r, c) => { const o = part(id, rod(r, Z, c, "z")); put(o, [D[0] + Math.cos(ang) * d, D[1] + Math.sin(ang) * d, 0]); return o; };
  const charge = roller("charge", aC, .66, .15, C.teal), dev = roller("toner", aT, .7, .19, 0x2a2a2e), trans = roller("transfer", aP, .72, .19, C.gold);
  const cart = part("toner", slab(1.0, .08, Z, C.ink, -1.45, 1.36, 0), slab(.08, .85, Z, C.ink, -1.93, 1.76, 0), slab(1.0, .06, Z, C.ink, -1.45, 2.16, 0), slab(1.0, .82, .06, C.ink, -1.45, 1.76, -Z / 2), slab(.86, .45, Z - .1, 0x101316, -1.44, 1.62, -.02, .12), ...[...Array(26)].map((_, i) => mesh(new T.IcosahedronGeometry(.05 + noise(i) * .07), 0x1c1f23, -1.8 + noise(i, 2) * .72, 1.84, -.9 + noise(i, 3) * 1.8)));
  const unit = part("laser", slab(1.5, .06, Z, 0x7d8f97, -1.5, 2.44, 0), slab(1.5, .42, .06, 0x7d8f97, -1.5, 2.62, -Z / 2), slab(.08, .42, Z, 0x7d8f97, -2.22, 2.62, 0)), hex = part("laser", rod(.2, .16, steel(), "y", 0, 0, 0, 6)); put(hex, [-.95, 2.62, 0]); const source = part("laser", slab(.5, .2, .26, C.mace, -1.86, 2.62, .55));
  const beamMat = glow(0xff2f4a), beamA = block(.035, .035, 1, beamMat, 0, 0, 0), beamB = block(.035, .035, 1, beamMat, 0, 0, 0), spot = mesh(new T.SphereGeometry(.07, 10, 8), glow(0xffd0d6)); [beamA, beamB, spot].forEach((m) => { m.castShadow = false; });
  const aim = (m, a, b) => { m.position.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2); m.lookAt(m.parent.localToWorld(new T.Vector3(...b))); m.scale.z = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); };
  const hot = part("fuser", rod(.23, Z, C.mace, "z")), press = part("fuser", rod(.23, Z, C.slate, "z")); put(hot, [1.3, 1.39, 0]); put(press, [1.3, .9, 0]);
  const dust = swarm(new T.IcosahedronGeometry(.032), 0x15181b, 90);

  // The paper is a ribbon that follows this path. s is the distance along it.
  const LEN = 2.6, S = [3.2, PI * .4, 3.4, PI * .95, 3.6], at = (s) => {
    if (s < S[0]) return [1.3 - s, .35]; s -= S[0]; if (s < S[1]) { const a = -PI / 2 - s / .4; return [-1.9 + Math.cos(a) * .4, .75 + Math.sin(a) * .4]; }
    s -= S[1]; if (s < S[2]) return [-1.9 + s, 1.15]; s -= S[2]; if (s < S[3]) { const a = -PI / 2 + s / .95; return [1.5 + Math.cos(a) * .95, 2.1 + Math.sin(a) * .95]; } s -= S[3]; return [1.5 - s, 3.05]; };
  const sc = S[0] + S[1] + 1.9, sf = sc + 1.3, LEAD = .9, n = 56, pos = new Float32Array((n + 1) * 6), uv = new Float32Array((n + 1) * 4), idx = [];
  for (let i = 0; i <= n; i++) { uv.set([1 - i / n, 1, 1 - i / n, 0], i * 4); if (i < n) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2); }
  const geo = new T.BufferGeometry(); geo.setAttribute("position", new T.BufferAttribute(pos, 3)); geo.setAttribute("uv", new T.BufferAttribute(uv, 2)); geo.setIndex(idx);
  const page = sketch(512, 416, paintPage), inked = new T.MeshBasicMaterial({ map: page.tex, side: T.DoubleSide }), blank = new T.MeshBasicMaterial({ color: 0xffffff, side: T.BackSide });
  inked.side = T.BackSide; blank.side = T.FrontSide; const sheet = part("paper", new T.Mesh(geo, inked), new T.Mesh(geo, blank)); sheet.children.forEach((m) => { m.frustumCulled = false; });
  const pg = new T.PlaneGeometry(Z, LEN); { const p = pg.attributes.position, q = pg.attributes.uv; for (let i = 0; i < p.count; i++) q.setXY(i, p.getY(i) / LEN + .5, .5 - p.getX(i) / Z); } const done = new T.Mesh(pg, new T.MeshBasicMaterial({ map: page.tex, side: T.DoubleSide }));
  const root = group(back, shell, tray, pick, drum, charge, dev, trans, cart, unit, hex, source, beamA, beamB, spot, hot, press, dust, sheet, done, front);

  const dots = document.createElement("canvas"); dots.width = dots.height = 6; { const x = dots.getContext("2d"); x.fillStyle = "#3b3f44"; x.fillRect(0, 0, 3, 3); x.fillRect(3, 3, 3, 3); }
  // On the drum the word is a mirror image, so that it prints the right way round.
  function paintDrum(x, w, h, word, r, states) {
    const X = (f) => (f + PI / 2) / TAU * w, wrap = (f) => { for (const o of [-3, -2, -1, 0, 1]) { x.save(); x.translate(o * w, 0); f(); x.restore(); } };
    x.fillStyle = "#1f8f86"; x.fillRect(0, 0, w, h);
    const span = Math.min(r, aP - aC), word1 = (a, b, colour, size) => { if (b - a < .002) return; wrap(() => { x.save(); x.beginPath(); x.rect(X(a), 0, X(b) - X(a), h); x.clip(); x.transform(0, -1, -1, 0, X((f1 + f2) / 2), h / 2); write(x, word, 0, 0, size, h * .86, colour); x.restore(); }); };
    if (states) wrap(() => { x.fillStyle = "#d8fff6"; const a = X(aC - r), b = X(aC - r + span), g = w / 32; for (let i = Math.ceil(a / g); i * g < b; i++) for (let j = 0; j < 8; j++) x.fillRect(i * g - 2, (j + .5) * h / 8 - 8, 4, 16); });
    const lead = Math.min(f1, aP - r), size = W0 / TAU * w * 1.28;
    word1(Math.max(f2, aL - r), lead, "#1f8f86", size * 1.16); word1(Math.max(f2, aL - r), Math.min(lead, aT - r), "#ffe07a", size); word1(Math.max(f2, aT - r), lead, "#0c0f11", size);
  }
  function paintPage(x, w, h, word, moved, fused) {
    x.fillStyle = "#ffffff"; x.fillRect(0, 0, w, h); const px = w / LEN, x1 = w - LEAD * px, len = W0 * R * px, size = len * 1.28, draw = (a, b, c) => { if (b <= a) return; x.save(); x.beginPath(); x.rect(x1 - len * b - 6, 0, len * (b - a) + 6, h); x.clip(); x.translate(x1 - len / 2, h / 2); x.rotate(PI / 2); write(x, word, 0, 0, size, h * .86, c); x.restore(); };
    draw(0, moved, x.createPattern(dots, "repeat")); draw(0, Math.min(moved, fused), "#0c0f11");
  }
  const pose = (t, hold, ctx) => {
    const open = on(t, 0, .9); put(front, [0, -open * .2, open * 2.2]); fade(front, 1 - lin(t, .35, .95)); fade(shell, 1 - lin(t, .5, .98) + lin(t, 6, 6.3));
    // The cartridge clears for a moment, so that you can see the powder on the drum.
    const see = 1 - .9 * (on(t, 3.62, 3.85) - on(t, 4, 4.15)); fade(cart, see); fade(dev, see);
    let r = t < 1 ? 0 : t < 2 ? 2.4 * lin(t, 1.05, 1.95) : t < 3 ? 2.4 + 1.06 * lin(t, 2.1, 2.9) : t < 4 ? 3.46 + 1.26 * lin(t, 3.05, 3.95) : 4.72 + 1.44 * lin(t, 4.4, 4.95), s = 3;
    if (t >= 4) s = t < 4.4 ? 3 + (sc + .709 - 3) * on(t, 4, 4.4) : sc + .709 + (r - 4.72) * R;
    if (t >= 5) { const k = lin(t, 5.05, 5.95); s = sc + 1.429 + k * 1.464; r = 6.16 + k * 2.928; }
    if (t >= 6) { s = sc + 2.893 + on(t, 6, 6.5) * (13.95 - sc - 2.893); r = 9.088 + lin(t, 6, 6.5) * 6; }
    drum.rotation.z = r; charge.rotation.z = -r * 3; dev.rotation.z = -r * 2.4; trans.rotation.z = -r * 2.5; pick.rotation.z = s * 5; hot.rotation.z = -s * 4; press.rotation.z = s * 4;
    skin.redraw([ctx.word, r.toFixed(3), t > 1].join(), ctx.word, r, t > 1.02);
    const moved = clamp((f1 - (aP - r)) / W0), fused = clamp((s - LEAD - sf) / (W0 * R)); page.redraw([ctx.word, moved.toFixed(2), fused.toFixed(2)].join(), ctx.word, moved, fused);
    for (let i = 0; i <= n; i++) { const [x, y] = at(Math.max(0, s - i / n * LEN)); pos.set([x, y, -Z / 2, x, y, Z / 2], i * 6); } geo.attributes.position.needsUpdate = true; geo.computeBoundingSphere();
    const zap = t > 2.1 && t < 2.9; beamA.visible = beamB.visible = spot.visible = zap; hex.rotation.y = (t > 2 && t < 3 ? t * 60 : 0) + (t > 2 && t <= 3 ? hold * 3 : 0);
    if (zap) { const z = .86 * (1 - 2 * ((t * 14) % 1)), e = [D[0] + Math.cos(aL) * R, D[1] + Math.sin(aL) * R, z]; aim(beamA, [-1.62, 2.62, .5], [-.95, 2.62, 0]); aim(beamB, [-.75, 2.62, 0], e); put(spot, e); }
    // Toner jumps from its roller to the spots that the laser drew.
    const go = t > 3 && t < 4 ? lin(t, 3.05, 3.95) : 0; for (let i = 0; i < 90; i++) { const k = (go * 6 + noise(i)) % 1, z = (noise(i, 4) - .5) * 1.7, live = go > .12 && go < .97, a = [-.69 + .19 + .02, 1.53 + noise(i, 6) * .16 - .04], b = [D[0] + Math.cos(aT) * R, D[1] + Math.sin(aT) * R + noise(i, 7) * .1]; dust.set(i, a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k + Math.sin(k * PI) * .05, z, live ? 1 : 0); } dust.done();
    hot.children[0].material.emissive.setHex(0xff3a10).multiplyScalar(t > 5 && t < 6.2 ? .75 + .2 * Math.sin(t * 30 + hold * 4) : .12);
    // The page lands face down, then turns over to show the word.
    const lift = on(t, 6.55, .95 + 6); done.visible = t > 6.54; sheet.visible = !done.visible; hop(done, [-.4, 3.06, 0], [.3, 3.6, 1.9], lift, .5); done.rotation.set(PI / 2 - lift * (PI / 2 + .18), 0, PI / 2 * (1 - lift) * -1);
  };
  return { root, pose, anchors: { body: back, tray, drum, charge, laser: hex, toner: cart, transfer: trans, fuser: hot, paper: sheet } };
}
