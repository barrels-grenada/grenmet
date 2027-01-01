import questions from "./questions.json";
import objectives from "./objectives.json";
export { questions, objectives };
const KEY = "digital-grenada-mvp", DAY = 864e5, GAP = [0, 1, 3, 7, 14];
let s = { points: 0, m: {}, done: {}, q: {} };
try { s = { ...s, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { /* private browsing: play without saving */ }
export const state = s;
export const save = () => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* not saved */ } };
export const reset = () => { s.points = 0; s.m = {}; s.done = {}; s.q = {}; save(); };
// Points reward effort. Mastery moves only on a first try, and rises only when a review is due.
export function record(objective, firstTry) {
  const m = (s.m[objective] ||= { l: 0, due: 0, seen: 0 }), now = Date.now();
  m.seen++; s.points += firstTry ? 10 : 4;
  if (!firstTry) { m.l = Math.max(0, m.l - 1); m.due = now; }
  else if (now >= m.due) { m.l = Math.min(4, m.l + 1); m.due = now + GAP[m.l] * DAY; }
  save();
}
export const seen = (q) => { if (q.id) { s.q[q.id] = Date.now(); save(); } };
// `what` is "all", a section number, or a list of objectives. Takes the least recently seen
// question from each objective in turn, starting with objectives that are due for review.
export function pick(what, beyond, n = 5) {
  const now = Date.now(), rank = (o) => { const m = s.m[o]; return (!m ? 1 : m.due <= now ? 0 : 2 + m.l) + Math.random() * .9; };
  const by = {};
  for (const q of mix(questions)) if ((what === "all" || (Array.isArray(what) ? what.includes(q.o) : q.o.split(".")[0] === what)) && (beyond || !q.b)) (by[q.o] ||= []).push(q);
  const piles = Object.entries(by).map(([o, qs]) => [rank(o), qs.sort((a, b) => (s.q[a.id] || 0) - (s.q[b.id] || 0))]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  const out = [];
  for (let k = 0; out.length < n && piles.some((x) => x[k]); k++) for (const x of piles) if (x[k] && out.length < n) out.push(x[k]);
  return out;
}
export const mix = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
