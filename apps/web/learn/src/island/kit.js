// Small building blocks for the lab machines. Every machine is posed by a pure function of time,
// so pausing, scrubbing backwards and slow motion all show the same picture for the same moment.
import * as T from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
export { T };
export const C = { ink: 0x15303a, white: 0xf7fbfc, mace: 0xc62b43, sun: 0xffc531, teal: 0x2ba7b8, leaf: 0x2f9a55, board: 0x1d6f52, gold: 0xe3b445, grey: 0x93a7ae, slate: 0x3a5560, sand: 0xf3dda0, wood: 0xc99a66 };
export const clamp = (x) => Math.min(1, Math.max(0, x));
export const ease = (x) => (x < .5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
/** Eased progress of a movement that starts at time a and ends at time b. */
export const on = (t, a, b) => ease(clamp((t - a) / (b - a)));
/** The same, but at constant speed. */
export const lin = (t, a, b) => clamp((t - a) / (b - a));
/** Rises to 1 and falls back to 0 between a and b. */
export const blip = (t, a, b) => Math.sin(Math.PI * lin(t, a, b));
export const mix3 = (a, b, k) => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * k);
export const put = (o, p) => { o.position.set(p[0], p[1], p[2]); return o; };
/** Moves in an arc: straight line plus a lift in the middle. */
export const hop = (o, a, b, k, lift = .6) => { const p = mix3(a, b, k); p[1] += Math.sin(Math.PI * k) * lift; put(o, p); };

let steelMap;
function steelTexture() {
  if (steelMap) return steelMap;
  const c = document.createElement("canvas"); c.width = c.height = 128; const x = c.getContext("2d");
  const g = x.createRadialGradient(46, 38, 4, 64, 64, 68); [["0", "#ffffff"], [".3", "#dfe8eb"], [".62", "#a3b3ba"], [".85", "#65777f"], ["1", "#3c4c54"]].forEach(([s, k]) => g.addColorStop(+s, k));
  x.fillStyle = g; x.fillRect(0, 0, 128, 128); x.fillStyle = "#ffffff55"; x.fillRect(0, 74, 128, 9);
  steelMap = new T.CanvasTexture(c); steelMap.colorSpace = T.SRGBColorSpace; return steelMap;
}
export const steel = (tint = 0xffffff) => new T.MeshMatcapMaterial({ matcap: steelTexture(), color: tint });
export const matte = (c) => new T.MeshLambertMaterial({ color: c });
export const glow = (c) => new T.MeshBasicMaterial({ color: c });
const material = (c) => (typeof c === "number" ? matte(c) : c);
export const mesh = (geo, c, x = 0, y = 0, z = 0) => { const m = new T.Mesh(geo, material(c)); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; return m; };
export const slab = (w, h, d, c, x, y, z, r = .05) => mesh(new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.01, h / 2.01, d / 2.01)), c, x, y, z);
export const block = (w, h, d, c, x, y, z) => mesh(new T.BoxGeometry(w, h, d), c, x, y, z);
/** A cylinder lying along x, y or z. */
export const rod = (r, len, c, axis = "y", x = 0, y = 0, z = 0, sides = 36) => { const g = new T.CylinderGeometry(r, r, len, sides); if (axis === "x") g.rotateZ(Math.PI / 2); if (axis === "z") g.rotateX(Math.PI / 2); return mesh(g, c, x, y, z); };
export const group = (...kids) => { const g = new T.Group(); if (kids.length) g.add(...kids); return g; };
/** Marks an object as a part that the learner can tap. */
export const part = (id, ...kids) => { const g = group(...kids); g.userData.part = id; return g; };

export function fade(o, a) {
  o.visible = a > .02;
  o.traverse((m) => { if (m.material) { const see = a < 1; if (m.material.transparent !== see) { m.material.transparent = see; m.material.needsUpdate = true; } m.material.opacity = a; m.castShadow = a > .5; } });
}
/** A canvas you can redraw, used as a texture. */
export function sketch(w, h, draw) {
  const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d"), tex = new T.CanvasTexture(c); tex.colorSpace = T.SRGBColorSpace; tex.anisotropy = 4;
  let last; const redraw = (key, ...a) => { if (key === last) return; last = key; draw(x, w, h, ...a); tex.needsUpdate = true; };
  return { tex, redraw };
}
const FONT = "Grandstander, system-ui, sans-serif";
export function write(x, s, cx, cy, size, max, colour = "#15303a") {
  x.font = `800 ${size}px ${FONT}`; x.textAlign = "center"; x.textBaseline = "middle"; x.fillStyle = colour;
  const w = x.measureText(s).width; x.save(); x.translate(cx, cy); if (w > max) x.scale(max / w, 1); x.fillText(s, 0, size * .06); x.restore();
}
/** A flat plate with writing on it. `flat` lays it face up. */
export function plate(w, h, text, { back = "#ffffff", ink = "#15303a", flat = false, size = .62 } = {}) {
  const px = 150, s = sketch(Math.round(w * px), Math.round(h * px), (x, W, H, t, b, i) => { x.fillStyle = b; x.fillRect(0, 0, W, H); write(x, t, W / 2, H / 2, H * size, W * .9, i); });
  const m = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ map: s.tex })); if (flat) m.geometry.rotateX(-Math.PI / 2);
  m.say = (t, b = back, i = ink) => s.redraw(t + b + i, t, b, i); m.say(text); return m;
}
/** A grid of small lights whose colours can change one by one. */
export function lights(cols, rows, w, h, dx, dy, depth = .05) {
  const m = new T.InstancedMesh(new T.BoxGeometry(w, h, depth), new T.MeshBasicMaterial(), cols * rows), k = new T.Matrix4(), c = new T.Color();
  for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) m.setMatrixAt(r * cols + q, k.makeTranslation((q - (cols - 1) / 2) * dx, ((rows - 1) / 2 - r) * dy, 0));
  m.tint = (i, hex) => m.setColorAt(i, c.set(hex)); for (let i = 0; i < cols * rows; i++) m.tint(i, 0);
  m.done = () => { m.instanceColor.needsUpdate = true; }; return m;
}
/** Many copies of one small shape, moved individually. Hide one by giving it size 0. */
export function swarm(geo, c, n) {
  const m = new T.InstancedMesh(geo, material(c), n), d = new T.Object3D(); m.frustumCulled = false;
  m.set = (i, x, y, z, s = 1) => { d.position.set(x, y, z); d.scale.setScalar(Math.max(s, .0001)); d.updateMatrix(); m.setMatrixAt(i, d.matrix); };
  m.done = () => { m.instanceMatrix.needsUpdate = true; }; for (let i = 0; i < n; i++) m.set(i, 0, 0, 0, 0); return m;
}
/** The same "random" numbers every time, so a paused frame never flickers. */
export const noise = (i, k = 1) => { const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };
