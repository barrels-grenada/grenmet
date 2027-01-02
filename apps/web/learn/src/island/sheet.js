// A very small spreadsheet engine: cells are strings, formulas start with "=".
const colNo = (c) => c.charCodeAt(0) - 65;
// Error codes match the ones real spreadsheets show in the cell.
const oops = (msg, code = "#ERROR!") => Object.assign(Error(msg), { code });
const NAMES = ["SUM", "AVERAGE", "MAX", "MIN", "COUNT", "COUNTA", "COUNTIF", "IF", "VLOOKUP"];
/** Phone keyboards type curly quotes, which no spreadsheet accepts. */
export const tidy = (f) => f.replace(/[\u201c\u201d\u201e]/g, '"').trim();
/** The cells each reference in a formula points to, in order. */
export const refs = (f) => (f[0] !== "=" ? [] : f.replace(/"[^"]*"/g, "").toUpperCase().match(/\$?[A-Z]\$?\d+(:\$?[A-Z]\$?\d+)?/g) || []).map((text) => {
  const [a, b = a] = text.replaceAll("$", "").split(":"), out = [];
  for (let c = colNo(a); c <= colNo(b); c++) for (let q = +a.slice(1); q <= Math.min(99, +b.slice(1)); q++) out.push(String.fromCharCode(65 + c) + q);
  return { text, cells: out };
});
export const shift = (f, dr) => f.replace(/"[^"]*"|(\$?)([A-Z])(\$?)(\d+)(?![\d(])/gi, (m, a, c, b, r) => c ? a + c + b + (b ? r : +r + dr) : m);

export function evaluate(cells, id, seen = []) {
  const raw = cells[id] ?? "";
  if (raw[0] !== "=") return raw === "" ? "" : isNaN(raw) ? raw : +raw;
  if (seen.includes(id)) throw oops("This formula refers to itself", "#REF!");
  const src = raw.slice(1).replace(/"[^"]*"|[^"]+/g, (m) => (m[0] === '"' ? m : m.toUpperCase())).trim();
  const t = src.match(/"[^"]*"|\$?[A-Z]\$?\d+|[A-Z]+|\d*\.?\d+|<=|>=|<>|[-+*/^(),:<>=]|\S/g) || [];
  let i = 0;
  const ref = (s) => /^\$?[A-Z]\$?\d+$/.test(s || "");
  const get = (r) => evaluate(cells, r, [...seen, id]);
  const num = (v) => { if (v === "") return 0; if (typeof v !== "number") throw oops("A text cell can't be used in a sum", "#VALUE!"); return v; };
  const need = (x) => { if (t[i++] !== x) throw oops(x === ")" ? "A closing bracket is missing" : `Expected ${x}`); };
  function atom() {
    const k = t[i++];
    if (k === undefined) throw oops("The formula is not finished");
    if (k === "-") return -num(atom());
    if (k === "(") { const v = cmp(); need(")"); return v; }
    if (k[0] === '"') return k.slice(1, -1);
    if (ref(k)) {
      const a = k.replaceAll("$", "");
      if (t[i] !== ":") return get(a);
      i++; if (!ref(t[i])) throw oops("The range is not finished");
      const b = t[i++].replaceAll("$", ""), out = [];
      const [c1, c2] = [colNo(a), colNo(b)].sort((x, y) => x - y), [r1, r2] = [+a.slice(1), +b.slice(1)].sort((x, y) => x - y);
      if (r2 > 99) throw oops("That range is too big");
      for (let c = c1; c <= c2; c++) for (let r = r1; r <= r2; r++) out.push(get(String.fromCharCode(65 + c) + r));
      return Object.assign(out, { rows: r2 - r1 + 1 });
    }
    if (!isNaN(k)) return +k;
    if (/^[A-Z]+$/.test(k) && t[i] === "(") {
      i++; const args = [];
      if (t[i] !== ")") do args.push(cmp()); while (t[i] === "," && ++i);
      need(")"); return call(k, args);
    }
    if (k === "TRUE" || k === "FALSE") return k === "TRUE";
    if (NAMES.includes(k)) throw oops(`${k} needs an opening bracket straight after it`);
    throw oops(`"${k}" is not something this sheet understands`, /^[A-Z]/.test(k) ? "#NAME?" : "#ERROR!");
  }
  function call(name, args) {
    const all = args.flat(), n = all.filter((v) => typeof v === "number");
    const sum = n.reduce((a, b) => a + b, 0);
    if (name === "SUM") return sum;
    if (name === "AVERAGE") { if (!n.length) throw oops("There are no numbers to average", "#DIV/0!"); return sum / n.length; }
    if (name === "MAX") return n.length ? Math.max(...n) : 0;
    if (name === "MIN") return n.length ? Math.min(...n) : 0;
    if (name === "COUNT") return n.length;
    if (name === "COUNTA") return all.filter((v) => v !== "").length;
    if (name === "IF") return args[0] ? args[1] ?? true : args[2] ?? false;
    if (name === "COUNTIF") {
      if (args.length !== 2 || !Array.isArray(args[0])) throw oops("COUNTIF needs a range, then a condition");
      const [, op, v] = String(args[1]).match(/^(<=|>=|<>|<|>|=)?(.*)$/);
      return args[0].filter((x) => x !== "" && test(typeof x === "string" ? x.toUpperCase() : x, op || "=", v !== "" && !isNaN(v) ? +v : v.toUpperCase())).length;
    }
    if (name === "VLOOKUP") {
      const [want, area, col, exact] = args;
      if (args.length < 3 || !Array.isArray(area)) throw oops("VLOOKUP needs a value, a table range, a column number, then FALSE");
      if (args.length < 4 || (exact !== false && exact !== 0)) throw oops("In this practice sheet, end VLOOKUP with FALSE to get an exact match");
      const h = area.rows, same = (x) => String(x).toUpperCase() === String(want).toUpperCase();
      if (!(col >= 1 && col <= area.length / h)) throw oops("That column number is outside the table", "#REF!");
      const row = area.slice(0, h).findIndex(same);
      if (row < 0) throw oops(`${want} is not in the first column of the table`, "#N/A");
      return area[(Math.trunc(col) - 1) * h + row];
    }
    throw oops(`This sheet has no function called ${name}`, "#NAME?");
  }
  const test = (a, op, b) => op !== "=" && op !== "<>" && typeof a !== typeof b ? false
    : ({ "=": a === b, "<>": a !== b, "<": a < b, ">": a > b, "<=": a <= b, ">=": a >= b })[op];
  const bin = (next, ops) => () => {
    let a = next();
    while (ops[t[i]]) { const f = ops[t[i++]]; a = f(num(a), num(next())); }
    return a;
  };
  const pow = bin(atom, { "^": (a, b) => a ** b });
  const mul = bin(pow, { "*": (a, b) => a * b, "/": (a, b) => { if (!b) throw oops("You can't divide by zero", "#DIV/0!"); return a / b; } });
  const add = bin(mul, { "+": (a, b) => a + b, "-": (a, b) => a - b });
  function cmp() { const a = add(); if (/^(<=|>=|<>|<|>|=)$/.test(t[i] || "")) { const op = t[i++]; return test(a, op, add()); } return a; }
  const v = cmp();
  if (i < t.length) throw oops(`Check the part near "${t[i]}"`);
  if (Array.isArray(v)) throw oops("A range needs a function, such as SUM");
  if (typeof v === "number" && !Number.isFinite(v)) throw oops("This formula has no number as its answer, or the answer is too large", "#NUM!");
  return v;
}
