// The computer coming apart, the processor at work, and the two kinds of memory.
import { T, C, clamp, ease, on, lin, blip, mix3, put, hop, steel, matte, glow, mesh, slab, block, rod, group, part, fade, plate, sketch, write, lights, swarm, noise } from "./kit.js";
const PI = Math.PI;
const fan = (r, c = C.slate) => { const hub = rod(r * .28, .1, c, "z"), spin = group(hub); for (let i = 0; i < 7; i++) { const b = block(r * .62, r * .3, .025, c, r * .55, 0, 0); b.rotation.x = .6; const a = group(b); a.rotation.z = i / 7 * PI * 2; spin.add(a); } const ring = mesh(new T.TorusGeometry(r, .05, 8, 32), C.ink), g = group(ring, spin); g.spin = spin; return g; };

/* ---------- the computer ---------- */
export function tower() {
  const W = 3, H = 3.3, D = 1.5, y0 = .12, mid = y0 + H / 2, shell = 0x4d6c78;
  const led = mesh(new T.SphereGeometry(.05, 12, 8), glow(C.sun), W / 2 + .09, y0 + H - .4, .3);
  const vents = [...Array(9)].map((_, i) => block(.03, .05, .9, C.ink, W / 2 + .09, y0 + .5 + i * .16, 0));
  const box = part("box", slab(W, .1, D, shell, 0, y0 + .05, 0), slab(W, .1, D, shell, 0, y0 + H - .05, 0), slab(W, H, .06, 0x5b7a86, 0, mid, -D / 2 + .03), slab(.08, H, D, shell, -W / 2 + .04, mid, 0), slab(.16, H, D, shell, W / 2, mid, 0), led, ...vents, ...[-1.2, 1.2].map((x) => slab(.4, .12, D * .9, C.ink, x, .06, 0)));
  const side = part("side", slab(W + .1, H, .06, 0x7d9aa4, 0, 0, 0), ...[...Array(6)].map((_, i) => block(.9, .05, .02, C.ink, -.7, .9 - i * .14, .04)));

  const psu = part("psu", slab(1.05, .68, 1.15, C.grey, 0, 0, 0), plate(.72, .3, "230 V in", { back: "#ffc531" }));
  psu.children[1].position.set(0, -.08, .585);
  ["#c62b43", "#ffc531", "#15303a"].forEach((c, i) => psu.add(mesh(new T.TubeGeometry(new T.CatmullRomCurve3([new T.Vector3(.5, .1 + i * .08, .3), new T.Vector3(.8, .2 + i * .1, .35), new T.Vector3(.86, .52 + i * .06, .1)]), 12, .035, 6), new T.Color(c).getHex())));

  const board = part("board", slab(1.95, 2.1, .06, C.board, 0, 0, 0, .02));
  const add = (w, h, d, c, x, y) => board.add(slab(w, h, d, c, x, y, .03 + d / 2, .02));
  add(.28, .95, .34, C.grey, -.83, .52); add(.62, .62, .05, C.sand, -.13, .4); add(1.3, .09, .09, C.ink, .05, -.62); add(1.3, .09, .09, C.slate, .05, -.86);
  add(.34, .34, .05, C.ink, .5, -.3); [.56, .74].forEach((x) => add(.07, 1.25, .08, C.ink, x, .3));
  for (let i = 0; i < 9; i++) board.add(rod(.05, .12, i % 3 ? C.grey : C.gold, "z", -.62 + (i % 5) * .16, i < 5 ? .86 : -.08, .09, 12));
  for (let i = 0; i < 11; i++) board.add(block(.012, .3 + noise(i) * .5, .004, C.gold, -.7 + i * .15, -.35 - noise(i, 2) * .3, .034));

  const cpu = part("cpu", slab(.5, .5, .04, C.leaf, 0, 0, 0, .01), slab(.38, .38, .06, steel(), 0, 0, .04, .02));
  const cooler = part("cooler", block(.4, .4, .06, steel(0xe8b27a), 0, 0, -.2)); for (let i = 0; i < 9; i++) cooler.add(block(.045, .72, .3, steel(), -.34 + i * .085, 0, 0));
  const cf = fan(.36); cf.position.z = .22; cooler.add(cf);
  const stick = () => { const g = group(slab(1.2, .34, .05, C.board, 0, 0, 0, .01), block(1.1, .04, .055, C.gold, 0, -.155, 0)); for (let i = 0; i < 4; i++) g.add(slab(.2, .2, .04, C.ink, -.42 + i * .28, .03, .04, .01)); return g; };
  const sticks = [stick(), stick()], ram = part("ram", ...sticks);
  const gpu = part("gpu", slab(1.5, .74, .16, 0x47707f, 0, 0, 0), block(1.3, .05, .1, C.gold, 0, .38, -.06)); const gf = [-.36, .36].map((x) => { const f = fan(.28, C.white); f.position.set(x, 0, .1); gpu.add(f); return f; });
  const hdd = part("hdd", slab(.95, .26, .68, steel(), 0, 0, 0), slab(.7, .02, .5, C.white, 0, .14, 0, .01), slab(.6, .06, .03, C.leaf, 0, -.05, .345, .01));
  const ssd = part("ssd", slab(.7, .08, .5, C.teal, 0, 0, 0), slab(.4, .012, .25, C.white, 0, .045, 0, .005));
  const dvd = part("dvd", slab(.95, .28, .95, C.grey, 0, 0, 0)), disc = group(slab(.62, .04, .8, C.ink, 0, 0, 0, .01), rod(.29, .03, steel(0xbfe8f2), "y", 0, .03, .04), rod(.07, .04, C.ink, "y", 0, .035, .04)); dvd.add(disc);
  const root = group(box, side, board, psu, cpu, cooler, ram, gpu, hdd, ssd, dvd);

  // Where each part sits, and where it goes when it is taken out: [x, y, z].
  const bx = -.42, by = y0 + 2.08, bz = -.62;
  const PLACE = { psu: [[-.88, y0 + .5, 0], [-2.75, .5, 1.5]], board: [[bx, by, bz], [-.15, 2.15, -.1]], cpu: [[bx - .13, by + .4, bz + .1], [-.28, 2.55, .85]], cooler: [[bx - .13, by + .4, bz + .4], [-1.75, 3.5, 1.1]], gpu: [[bx + .1, by - .66, bz + .5], [-2.55, 2, 1.1]], hdd: [[.93, y0 + .45, .05], [2.55, .3, 1.35]], ssd: [[.93, y0 + .95, .05], [2.6, 1.15, 1.35]], dvd: [[.93, y0 + 2.8, 0], [2.5, 2.3, 1.1]] };
  const START = { side: [0, .95], psu: [1, 1.9], hdd: [2.0, 2.7], ssd: [2.15, 2.85], dvd: [2.3, 3], ram: [3, 3.9], cooler: [4, 4.6], cpu: [4.5, 5], gpu: [5, 5.5], board: [5.45, 6], box: [5.5, 6] };
  const parts = { psu, board, cpu, cooler, gpu, hdd, ssd, dvd };
  const pose = (t) => {
    const k = (id) => lin(t, ...START[id]);
    // Out through the open side first, then across to its place on the table.
    const travel = (o, [a, b], q) => { const z = ease(clamp(q / .5)), xy = ease(clamp((q - .3) / .7)); o.position.set(a[0] + (b[0] - a[0]) * xy, a[1] + (b[1] - a[1]) * xy, a[2] + (b[2] + .3 - a[2]) * z - .3 * xy); return xy; };
    for (const id in parts) { const xy = travel(parts[id], PLACE[id], k(id)); if (id === "gpu") gpu.rotation.x = PI / 2 * (1 - xy); }
    sticks.forEach((s, i) => { const xy = travel(s, [[bx + .56 + i * .18, by + .3, bz + .24], [1.15, 3.95 - i * .5, .7 + i * .15]], k("ram")); s.rotation.set(0, PI / 2 * (1 - xy), PI / 2 * (1 - xy)); });
    disc.position.z = .06 + .42 * on(t, 2.75, 3);
    const s = k("side"); put(side, [-2.6 * ease(clamp((s - .25) / .75)), mid, D / 2 + .04 + .7 * ease(clamp(s / .5))]); fade(side, 1 - lin(s, .6, 1));
    box.position.z = -2.3 * on(t, ...START.box); fade(box, 1 - .72 * on(t, ...START.box));
    led.material.color.set(t < .02 ? C.sun : C.ink);
  };
  return { root, pose, anchors: { box, side, psu, board, cpu, cooler, ram, gpu, hdd, ssd, dvd } };
}

/* ---------- the processor ---------- */
export function cpu() {
  const LOCK = ["LOAD 3", "ADD 4", "STORE 5", "12", "8", ""], lx = -2.35, lz = (i) => -1.55 + i * .62;
  const ram = part("ram", slab(2.5, .14, 4.1, C.board, lx, .09, 0)); const lockers = LOCK.map((s, i) => { const b = slab(1.6, .26, .52, i < 3 ? C.teal : C.leaf, lx + .3, .28, lz(i)), p = plate(1.42, .4, s, { flat: true, size: .8 }); p.position.set(lx + .3, .42, lz(i)); const n = plate(.4, .4, String(i), { flat: true, back: "#1d6f52", ink: "#ffffff", size: .8 }); n.position.set(lx - .85, .165, lz(i)); ram.add(b, p, n); return { b, p }; });
  const cx = 1.6, base = slab(3.7, .14, 3.7, C.leaf, cx, .09, 0), pads = [...Array(44)].map((_, i) => { const s = i % 4, q = -1.55 + Math.floor(i / 4) * .31; return block(s < 2 ? .16 : .1, .03, s < 2 ? .1 : .16, C.gold, cx + (s === 0 ? -1.7 : s === 1 ? 1.7 : q), .17, s < 2 ? q : s === 2 ? -1.7 : 1.7); });
  const die = slab(3.05, .1, 3.05, 0x20333c, cx, .2, 0), grid = [...Array(13)].map((_, i) => block(i % 2 ? .012 : 2.9, .006, i % 2 ? 2.9 : .012, 0x3f7f8d, cx + (i % 2 ? -1.45 + i * .24 : 0), .253, i % 2 ? 0 : -1.45 + i * .24));
  const lid = group(slab(3.25, .24, 3.25, steel(), 0, 0, 0, .1)), etch = plate(1.7, .42, "PROCESSOR", { flat: true, back: "#c3d0d5", ink: "#4a5d66" }); etch.position.y = .125; lid.add(etch);
  const unit = (id, c, x, z, w, d, name) => { const m = slab(w, .34, d, c, 0, .17, 0, .06), p = plate(w * .8, .36, name, { flat: true, back: "#" + new T.Color(c).getHexString(), ink: c === C.sun ? "#15303a" : "#ffffff", size: .78 }); p.position.set(0, .345, -d / 2 + .3); const g = part(id, m, p); g.position.set(x, .25, z); g.body = m; return g; };
  const cu = unit("cu", C.mace, cx - .75, -.72, 1.3, 1.35, "Control"), alu = unit("alu", C.sun, cx + .75, -.72, 1.3, 1.35, "ALU"), reg = unit("reg", C.teal, cx, .85, 2.8, 1.05, "Registers");
  const sum = plate(1.1, .4, "", { flat: true, size: .8 }); sum.position.set(0, .35, .25); alu.add(sum);
  const slot = plate(.9, .42, "", { flat: true, size: .8 }); slot.position.set(0, .35, .2); reg.add(slot);
  const order = plate(1.1, .4, "", { flat: true, size: .8 }); order.position.set(0, .35, .25); cu.add(order);
  const bus = part("bus", ...[-.3, 0, .3].map((z) => block(1.75, .05, .1, C.gold, -.5, .08, z)));
  const card = () => { const g = group(slab(1.24, .07, .5, C.white, 0, 0, 0), plate(1.16, .42, "", { flat: true, size: .8 })); g.children[1].position.y = .04; g.say = g.children[1].say; return g; };
  const cards = [card(), card(), card()], dots = swarm(new T.SphereGeometry(.09, 10, 8), glow(C.sun), 26);
  const root = group(ram, base, ...pads, die, ...grid, cu, alu, reg, bus, lid, ...cards, dots);
  const P = { ram: (i) => [lx + .3, .5, lz(i)], cu: [cx - .75, .75, -.47], alu: [cx + .75, .75, -.47], reg: [cx, .75, 1.05] };
  const lit = (u, k) => u.body.material.emissive.setHex(u === alu ? 0x6b4a00 : u === cu ? 0x7a1020 : 0x0c5560).multiplyScalar(k);
  const move = (c, text, a, b, t, t0, t1) => { const k = lin(t, t0, t1); if (k <= 0 || k >= 1) return; c.visible = true; c.say(text); hop(c, a, b, ease(k), .9); };
  let nd = 0; const pulse = (a, b, k) => { if (k > 0 && k < 1) { const p = mix3(a, b, k); dots.set(nd++, p[0], .22 + Math.sin(k * PI) * .5, p[2], 1); } };
  const pose = (t, hold) => {
    const up = on(t, 0, .8); lid.position.set(cx, .36 + up * 2.6, -up * 1.4); fade(lid, 1 - lin(t, .5, .95));
    [[cu, 1.05], [alu, 1.35], [reg, 1.65]].forEach(([u, a]) => { const k = on(t, a, a + .3); u.scale.y = .25 + .75 * k + .2 * blip(t, a, a + .3); });
    cards.forEach((c) => { c.visible = false; }); nd = 0;
    // Fetch: ask for instruction 0, and it comes back.
    pulse(P.cu, P.ram(0), lin(t, 2.05, 2.35)); move(cards[0], "LOAD 3", P.ram(0), P.cu, t, 2.4, 2.95);
    // Decode: the control unit alerts the parts that are needed.
    pulse(P.cu, P.ram(3), lin(t, 3.35, 3.75)); pulse(P.cu, P.reg, lin(t, 3.5, 3.9));
    // Execute: copy the number in box 3.
    move(cards[1], "12", P.ram(3), P.reg, t, 4.1, 4.85);
    // Go round again: fetch ADD 4, bring 8, add.
    pulse(P.cu, P.ram(1), lin(t, 5.0, 5.1)); move(cards[0], "ADD 4", P.ram(1), P.cu, t, 5.12, 5.34); move(cards[1], "8", P.ram(4), P.alu, t, 5.4, 5.62); move(cards[2], "12", P.reg, P.alu, t, 5.46, 5.66); move(cards[1], "20", P.alu, P.reg, t, 5.8, 5.98);
    move(cards[0], "STORE 5", P.ram(2), P.cu, t, 6.02, 6.36); move(cards[1], "20", P.reg, P.ram(5), t, 6.48, 6.9);
    const busy = t > 7 ? 1 : 0, w = (t - 7) * 3 + hold; if (busy) for (let i = 0; i < 24; i++) { const k = (w * .8 + i / 24) % 1, legs = [[P.ram(i % 3), P.cu], [P.ram(3 + i % 2), P.alu], [P.alu, P.reg], [P.reg, P.ram(5)]][i % 4]; pulse(...legs, k); }
    for (let i = nd; i < 26; i++) dots.set(i, 0, 0, 0, 0); dots.done();
    const beat = busy ? .5 + .5 * Math.sin(w * 14) : 0;
    lit(cu, Math.max(beat, blip(t, 2.9, 3.95), blip(t, 5.3, 5.5), blip(t, 6.3, 6.5))); lit(alu, Math.max(beat, blip(t, 5.6, 5.85))); lit(reg, Math.max(beat, blip(t, 4.8, 5), blip(t, 5.94, 6.05)));
    order.say(t < 2.95 ? "" : t < 5.0 ? "LOAD 3" : t < 5.34 ? "" : t < 6 ? "ADD 4" : t < 6.36 ? "" : "STORE 5"); slot.say(t < 4.85 ? "" : t < 5.98 ? "12" : "20"); sum.say(t < 5.64 || t > 5.8 ? "" : "12 + 8"); lockers[5].p.say(t < 6.9 ? "" : "20");
    const now = t < 2 ? -1 : t < 3 ? 0 : t < 4.9 ? 3 : t < 5.36 ? 1 : t < 5.7 ? 4 : t < 6 ? -1 : t < 6.4 ? 2 : t < 7 ? 5 : -1; lockers.forEach((l, i) => l.b.material.emissive.setHex(i === now ? 0x6b5200 : 0));
  };
  return { root, pose, anchors: { ram, cu, alu, reg, bus, chip: die } };
}

/* ---------- RAM and ROM ---------- */
export function memory() {
  const N = 8, bits = lights(N, N, .3, .17, .37, .215), letters = sketch(1024, 128, (x, w, h, s, lit) => { x.fillStyle = "#1d6f52"; x.fillRect(0, 0, w, h); [...s].forEach((c, i) => write(x, c, (i + .5) * w / 8, h / 2, 104, 110, lit > i ? "#ffc531" : "#1d6f52")); });
  const head = new T.Mesh(new T.PlaneGeometry(.37 * 8, .37), new T.MeshBasicMaterial({ map: letters.tex })); head.position.set(0, 1.0, .07); bits.position.set(0, -.08, .07);
  const ram = part("ram", slab(3.35, 2.45, .1, C.board, 0, .06, 0, .03), slab(3.0, .12, .12, C.gold, 0, -1.16, 0, .02), slab(3.6, .28, .4, C.ink, 0, -1.26, 0), bits, head); ram.position.set(-1.75, 1.42, 0);
  const rb = lights(6, 6, .16, .13, .225, .19), rom = part("rom", slab(1.75, 1.6, .24, 0x22333b, 0, 0, 0, .06), rb, ...[...Array(14)].map((_, i) => slab(.12, .1, .3, steel(), (i % 2 ? 1 : -1) * .93, -.66 + Math.floor(i / 2) * .22, -.02, .02))); rb.position.set(0, -.12, .14);
  const rl = plate(1.2, .24, "Start-up", { back: "#22333b", ink: "#ffc531", size: .8 }); rl.position.set(0, .6, .125); rom.add(rl); rom.position.set(1.65, 1.1, -.1);
  const disk = part("disk", slab(1.5, .36, 1.05, steel(), 0, 0, 0)), dl = plate(1.3, .5, "Empty", { flat: true, size: .62 }); dl.position.set(0, .19, .1); disk.add(dl); disk.position.set(1.65, .19, 1.55);
  const chip = part("cpu", slab(1.05, .1, .95, C.leaf, 0, 0, 0), slab(.8, .1, .72, steel(), 0, .08, 0)), ct = plate(.68, .26, "CPU", { flat: true, back: "#c3d0d5" }); ct.position.y = .14; chip.add(ct); chip.position.set(-.35, .07, 1.55);
  const lever = slab(.16, .42, .16, C.white, 0, .2, 0), arm = group(lever), sw = part("power", slab(.62, .24, .8, C.slate, 0, .12, 0), arm); arm.position.set(0, .22, 0); sw.position.set(3.35, 0, .9);
  const bulb = mesh(new T.SphereGeometry(.17, 18, 12), glow(C.sun), 3.35, .55, .15), post = rod(.05, .5, C.slate, "y", 3.35, .22, .15, 10);
  const wire = new T.CatmullRomCurve3([[3.3, .06, .55], [2.8, .05, -.75], [1.6, .05, -.8], [.2, .05, -.7], [-1.7, .05, -.55]].map((p) => new T.Vector3(...p))), cable = mesh(new T.TubeGeometry(wire, 60, .05, 6), C.mace);
  const flow = swarm(new T.SphereGeometry(.085, 8, 6), glow(C.sun), 14), rows = swarm(new T.BoxGeometry(.26, .1, .1), glow(C.sun), 64);
  const boot = group(slab(1.1, .34, .06, C.white, 0, 0, 0), plate(1.02, .26, "Start here", { size: .72 })); boot.children[1].position.z = .035;
  const root = group(ram, rom, disk, chip, sw, bulb, post, cable, flow, rows, boot);
  const at = new T.Vector3(), pattern = [...Array(36)].map((_, i) => noise(i, 5) > .45);
  const pose = (t, hold, ctx) => {
    const word = ctx.word.padEnd(8).slice(0, 8), n = ctx.word.length, kept = ctx.saved, on1 = lin(t, .25, .4), cut = lin(t, 4.3, 4.36), back = lin(t, 5.15, 5.25), power = clamp(on1 - cut + back);
    arm.rotation.x = .5 - 1 * ease(clamp(lin(t, .1, .3) - lin(t, 4.2, 4.32) + lin(t, 5, 5.15)));
    bulb.material.color.set(power > .5 ? C.sun : 0x3a4a50); wire.getPoint(0, at);
    for (let i = 0; i < 14; i++) { const q = (i / 14 + t * .9 + hold * .25) % 1; wire.getPointAt(q, at); flow.set(i, at.x, at.y + .04, at.z, power > .5 ? 1 : 0); } flow.done();
    // Each column is one letter: its eight bits, top to bottom.
    const typed = t < 4.3 ? lin(t, 2.05, 2.95) * n : 0, copied = lin(t, 3.05, 3.9) * 8, again = kept && t > 5 ? lin(t, 5.5, 5.95) * 8 : 0;
    for (let c = 0; c < N; c++) for (let r = 0; r < N; r++) {
      const i = r * N + c, code = word.charCodeAt(c), one = c < n && code >> (7 - r) & 1, shown = t < 4.3 ? c < typed : r < again;
      // As the power goes, the charge drains away over a moment, not all at once.
      const drain = t > 4.3 && t < 5 && c < n && one && noise(i, 3) > lin(t, 4.3, 4.6); bits.tint(i, power < .5 ? (drain ? 0x8a6a1d : 0x0b1a1f) : shown && one ? C.sun : 0x2c6f7a);
    }
    bits.done(); letters.redraw([word, t < 4.3 ? Math.ceil(typed) : again >= 8 ? 8 : 0].join(), word, t < 4.3 ? Math.ceil(typed) : again >= 8 ? 8 : 0);
    pattern.forEach((p, i) => rb.tint(i, p ? (power > .5 ? C.sun : 0xa67f22) : 0x35474f)); rb.done();
    const b = lin(t, 1.15, 1.85), b2 = lin(t, 5.25, 5.5), q = b > 0 && b < 1 ? b : b2 > 0 && b2 < 1 ? b2 : 0; boot.visible = q > 0; hop(boot, [1.65, 1.6, .3], [-.35, .5, 1.55], ease(q), .5);
    chip.children[1].material.color.set(power > .5 && t > 1.8 && t < 4.3 || t > 5.5 ? 0xffe39a : 0xffffff);
    let m = 0; const stream = (from, to, k) => { for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) { const f = clamp(k * 1.6 - r * .075 - c * .01), s = f > 0 && f < 1 && (word.charCodeAt(c) >> (7 - r) & 1); const a = [-1.75 + (c - 3.5) * .37, 1.34 + (3.5 - r) * .215, .15], d = [1.65 + (c - 3.5) * .14, .45, 1.6], p = mix3(from ? a : d, from ? d : a, ease(f)); rows.set(m++, p[0], p[1] + Math.sin(f * PI) * .5, p[2], s ? 1 : 0); } };
    if (kept && t > 3 && t < 4) stream(1, 0, lin(t, 3.05, 3.9)); else if (kept && t > 5) stream(0, 1, lin(t, 5.5, 5.95)); else for (let i = 0; i < 64; i++) rows.set(i, 0, 0, 0, 0); rows.done();
    dl.say(kept && t > 3.85 ? ctx.word : "Empty", kept && t > 3.85 ? "#ffc531" : "#ffffff");
    return .35 + .65 * power;
  };
  return { root, pose, anchors: { ram, rom, disk, cpu: chip, power: sw } };
}
