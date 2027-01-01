// Lesson L15: spreadsheet functions (5.3) and copying formulas (5.5).
// Predict what a copy does, repair seven broken formulas, then write three from scratch.
import { evaluate, refs, shift, tidy } from "./sheet.js";

const rows = [2, 3, 4, 5], down = (col, f) => Object.fromEntries(rows.map((r) => [col + r, shift(f, r - 2)]));
const STALL = { A1: "Item", B1: "Sold", C1: "Price", D1: "Sales", A2: "Fish cakes", B2: "40", C2: "3", A3: "Oil down", B3: "25", C3: "15", A4: "Roti", B4: "30", C4: "12", A5: "Juice", B5: "18", C5: "5", A7: "Trip share", B7: "0.5" };
const REST = { E1: "For the trip", F1: "Next week", A8: "Total sales", A9: "Average sales", A10: "Most sold", A11: "Sold under 30", A12: "Price of", B12: "Roti" };
const PSEUDO = '=IF B2>=30 THEN "Make more" ELSE "Same"';

export const BROKEN = { ...STALL, ...REST, ...down("D", "=B2*C2"), ...down("E", "=D2*B7"), ...down("F", PSEUDO), B8: "=SUM(D2:D4)", B9: "=AVG(D2:D5)", B10: "=MAX(B2-B5)", B11: "=COUNTIF(B2:B5,<30)", C12: "=VLOOKUP(B12,A2:C5,2,FALSE)" };
export const FIXED = { ...BROKEN, ...down("E", "=D2*$B$7"), ...down("F", '=IF(B2>=30,"Make more","Same")'), B8: "=SUM(D2:D5)", B9: "=AVERAGE(D2:D5)", B10: "=MAX(B2:B5)", B11: '=COUNTIF(B2:B5,"<30")', C12: "=VLOOKUP(B12,A2:C5,3,FALSE)" };
// A second set of inputs. A repair must work on both, so typed-in answers don't pass.
const OTHER = { B2: "30", B3: "52", B4: "9", B5: "29", C2: "4", C3: "6", C4: "11", C5: "2", B7: "0.25", B12: "Juice" };

export const FAULTS = [
  { cell: "B9", o: "5.3", p: ["=", "AVG", "(", "D2:D5", ")"], bad: [1], t: "Average sales shows #NAME?", s: "That code means the sheet doesn't recognise a name.",
    hint: "Read each word in the formula. Which one is not the full name of a function?", y: "Functions have exact names. AVERAGE is spelled out in full." },
  { cell: "B8", o: "5.3", p: ["=SUM(", "D2", ":", "D4", ")"], bad: [3], t: "The cash box has $945. The sheet says $855.", s: "There is no error code, so nobody noticed. The $90 of juice is missing.",
    hint: "Juice is in row 5. Where does the range stop?", y: "A range must reach the last row of data. This kind of mistake is dangerous because the sheet looks fine." },
  { cell: "B10", o: "5.3", p: ["=MAX(", "B2", "-", "B5", ")"], bad: [2], t: "Most sold shows 22, but no item sold 22.", s: "The formula should look at every number from B2 to B5.",
    hint: "40 take away 18 is 22. Which sign made the sheet subtract?", y: "A colon means \"from here to there\". A minus sign subtracts one cell from the other." },
  { cell: "B11", o: "5.3", p: ["=COUNTIF(", "B2:B5", ",", "<30", ")"], bad: [3], t: "Sold under 30 shows an error.", s: "It should count the items that sold fewer than 30.",
    hint: "The range is fine. How should the condition be written?", near: "Roti sold exactly 30. Is that under 30?", y: "COUNTIF needs its condition in quotation marks: \"<30\"." },
  { cell: "F2", copy: true, o: "5.3", p: ["=IF", "B2>=30", "THEN", '"Make more"', "ELSE", '"Same"'], bad: [2, 4], t: "Next week should say \"Make more\" if an item sold 30 or more, and \"Same\" if it didn't.", s: "Someone wrote pseudocode in the cell.",
    hint: "Which words belong in pseudocode, not in a spreadsheet?", near: "Fish cakes sold 40, so F2 should say Make more.", late: "Roti sold exactly 30. Does your test include 30 itself?", y: "IF is a function here: IF(test, value if true, value if false). Commas do the work of THEN and ELSE." },
  { cell: "E2", copy: true, o: "5.5", p: ["=", "D2", "*", "B7"], bad: [3], t: "Oil down has raised $354,375 for the trip!", s: "Half of $375 is not $354,375. E2 is right, but every copy below it is wrong.",
    hint: "The copies moved down one row at a time. Which reference should have stayed where it was?", late: "Look at what moved when you copied.", y: "The share is kept in one cell, so every copy must point at it. $B$7 is an absolute reference: it doesn't move." },
  { cell: "C12", o: "5.3", p: ["=VLOOKUP(", "B12", ",", "A2:C5", ",", "2", ",", "FALSE", ")"], bad: [5], t: "Price of roti shows 30. Roti costs $12.", s: "VLOOKUP found the roti row, then read from the wrong column.",
    hint: "Count the columns in A2:C5. Item is 1, Sold is 2. Which number is Price?", y: "VLOOKUP needs four things: what to find, which table, which column of that table, and FALSE for an exact match." },
];

/** "" when the repair works on both sets of inputs, otherwise what to tell the student. */
export function verify(cells, fault) {
  const ids = fault.copy ? rows.map((r) => fault.cell[0] + r) : [fault.cell];
  const mine = Object.fromEntries(ids.map((id) => [id, cells[id] || ""]));
  for (const [n, input] of [{}, OTHER].entries()) for (const id of ids) {
    const later = id !== fault.cell, want = evaluate({ ...FIXED, ...input }, id); let got;
    try { got = evaluate({ ...FIXED, ...input, ...mine }, id); } catch (e) { return later ? `${fault.cell} works. Now copy it down to row 5.` : `${e.message}.`; }
    if (typeof got === typeof want && (typeof got === "number" ? Math.abs(got - want) < 1e-9 : String(got).toUpperCase() === String(want).toUpperCase())) continue;
    if (n) return `${id} looks right now, but it would be wrong if the numbers in the sheet changed. Use cell names that cover everything it needs, with no typed answers.`;
    return later ? (shift(mine[fault.cell], +id.slice(1) - 2) === mine[id] ? `${fault.cell} is right, but ${id} shows ${got}. ${fault.late}` : `${fault.cell} works. Now copy it down to row 5.`) : `${id} shows ${got === "" ? "nothing" : got}. ${fault.near || fault.hint}`;
  }
  return "";
}

const flat = (f) => f.toUpperCase().replace(/\s|\$/g, "");
const run = (f, cells) => { try { return evaluate({ ...cells, Z1: f }, "Z1"); } catch { return undefined; } };
const marks = Object.fromEntries(Array.from({ length: 30 }, (_, i) => ["C" + (i + 2), String([50, 49, 71, 38, 50, 90, 12][i % 7])]));
// Full marks if the formula works. If not, the parts are marked one by one.
export const WRITE = [
  { o: "5.3", q: "Thirty test marks are in cells C2 to C31. Write a formula to count how many are 50 or more.", model: '=COUNTIF(C2:C31,">=50")',
    works: (f) => [marks, { ...marks, C31: "50", C2: "3" }, { ...marks, C31: "3", C2: "88" }].every((c) => run(f, c) === Object.values(c).filter((x) => +x >= 50).length),
    parts: [["Uses =COUNTIF", /^=COUNTIF\(/], ["Range C2:C31", /C2:C31/], ["Condition \">=50\" in quotation marks", /">=50"/]] },
  { o: "5.3", q: "Cell E4 holds the hours a worker did this week. Write a formula for F4 that shows Overtime if the hours are more than 40, and Normal if they are not.", model: '=IF(E4>40,"Overtime","Normal")',
    works: (f) => [[39, "NORMAL"], [40, "NORMAL"], [41, "OVERTIME"], [60, "OVERTIME"]].every(([h, w]) => String(run(f, { E4: String(h) })).toUpperCase() === w),
    parts: [["Uses =IF with brackets", /^=IF\(.*\)$/], ["Test E4>40", /E4>40(?!\d)/], ["\"Overtime\" for true", /,"OVERTIME"/], ["\"Normal\" for false", /,"NORMAL"\)?$/]] },
  { o: "5.5", q: "F2 holds the formula =E2*$H$1. It is copied down to F10. Write the formula that F10 now holds.", model: "=E10*$H$1",
    works: (f) => /^=E10\*\$H\$1$/.test(f.toUpperCase().replace(/\s/g, "")),
    parts: [["E2 has become E10", /E10/], ["$H$1 has not changed", { test: (_, raw) => /\$H\$1(?!\d)/.test(raw.toUpperCase()) }]] },
];
export const score = (t, f) => { const all = t.works(f); return t.parts.map(([name, re]) => [name, all || re.test(flat(f), f)]); };

export function createRepair({ $, esc, tell, show, say, ask, record, finish, home }) {
  const value = (cells, id) => { try { const x = evaluate(cells, id); return typeof x === "number" ? [(+x.toFixed(2)).toLocaleString("en-US"), "num"] : [typeof x === "boolean" ? String(x).toUpperCase() : x, ""]; } catch (e) { return [e.code || "#ERROR!", "err"]; } };
  // Colours the cells a formula points at, in the sheet and in the formula itself.
  const paint = (f) => { let n = 0; return esc(f || "").replace(/&quot;.*?&quot;|\$?[A-Z]\$?\d+(:\$?[A-Z]\$?\d+)?/gi, (m) => (m[0] === "&" ? m : `<mark class="r${n++ % 3}">${m}</mark>`)); };
  function grid(cells, { cols, last, at }) {
    const look = refs(cells[at] || "");
    return `<div class="sheetwrap"><table class="sheet still"><tr><th></th>${[...cols].map((c) => `<th>${c}</th>`).join("")}</tr>${Array.from({ length: last }, (_, i) => `<tr><th>${i + 1}</th>${[...cols].map((c) => {
      const id = c + (i + 1), [x, k] = value(cells, id), n = look.findIndex((r) => r.cells.includes(id));
      return `<td data-at="${id}" class="${k} ${id === at ? "sel" : ""} ${n < 0 ? "" : "r" + (n % 3)}">${esc(x)}</td>`; }).join("")}</tr>`).join("")}</table></div>`;
  }
  const reveal = () => { const w = $(".sheetwrap"), c = w && $(".sel", w); if (c && c.offsetLeft + c.offsetWidth > w.clientWidth) w.scrollLeft = c.offsetLeft + c.offsetWidth - w.clientWidth + 8; };

  /* ---------- part 1: predict the copy ---------- */
  const COPIES = [
    { at: "D2", to: "D3", f: "=B2*C2", col: { D2: "=B2*C2" }, t: "D2 works out the sales of fish cakes. We copy it down one row, to D3.", a: "=B3*C3", w: ["=B2*C2", "=C2*D2"],
      y: "Both references moved down one row with the copy. These are relative references.", why: { "=B2*C2": "That would show the fish cake sales again, on the oil down row.", "=C2*D2": "Copying down changes the row numbers. The letters stay the same." } },
    { at: "E2", to: "E3", f: "=D2*B7", col: { ...down("D", "=B2*C2"), E1: "For the trip", E2: "=D2*B7" }, t: "Half the sales go to the class trip. The half is kept in B7. We copy E2 down one row, to E3.", a: "=D3*B8", w: ["=D3*B7", "=D2*B7"],
      y: "B7 moved as well, and now points at B8, which is empty. That is why E3 shows 0. The sheet can't tell that you wanted B7 to stay.", why: { "=D3*B7": "That is what we want, but the sheet moves every plain reference, including B7.", "=D2*B7": "A copy down one row moves plain references down one row." } },
    { at: "E2", to: "E3", f: "=D2*$B$7", col: { ...down("D", "=B2*C2"), E1: "For the trip", E2: "=D2*$B$7" }, t: "Now B7 is written as $B$7. We copy E2 down again.", a: "=D3*$B$7", w: ["=D3*$B$8", "=$D$3*$B$7"],
      y: "$B$7 stayed still and D2 moved to D3. The $ signs make an absolute reference.", why: { "=D3*$B$8": "The $ in front of the 7 stops the row number from changing.", "=$D$3*$B$7": "Copying never adds $ signs. D2 had none, so it still moves freely." } },
  ];
  function predict(i = 0) {
    const c = COPIES[i], cells = { ...STALL, ...c.col }, cols = i ? "ABCDE" : "ABCD";
    show(`<h1>What will the copy say?</h1><div class="two"><div><p class="small">Copy ${i + 1} of 3</p><p>${esc(c.t)}</p><p class="formula" id="now">${c.at} ${paint(c.f)}</p><div id="q"></div></div><div id="g">${grid(cells, { cols, last: 7, at: c.at })}</div></div>`, { wide: true });
    reveal();
    ask($("#q"), { q: `What will ${c.to} hold?`, a: c.a, w: c.w, why: c.why, y: c.y, o: "5.5", next: i < 2 ? "Next copy" : "Start the repairs" }, () => (i < 2 ? predict(i + 1) : fault(0, { ...BROKEN })));
    // Show the copy landing as soon as the student has settled on the right answer.
    $("#q").addEventListener("click", () => {
      if (!$("#q .right") || $("#now").dataset.done) return;
      $("#now").dataset.done = 1; cells[c.to] = c.a; $("#now").innerHTML = `${c.to} ${paint(c.a)}`;
      $("#g").innerHTML = grid(cells, { cols, last: 7, at: c.to }); reveal();
    });
  }

  /* ---------- part 2: repair ---------- */
  function fault(i, cells) {
    if (i === FAULTS.length) return write(0, 0);
    const f = FAULTS[i]; let first = true;
    show(`<h1>${esc(f.t)}</h1><div class="two"><div><p class="small">Fault ${i + 1} of ${FAULTS.length}. Cell ${f.cell}</p><p>${esc(f.s)}</p><p><b>Tap the part that is wrong.</b></p><div class="chips">${f.p.map((x, n) => `<button data-n="${n}">${esc(x)}</button>`).join("")}</div><div id="fix"></div><div class="fb"></div></div><div id="g"></div></div>`, { wide: true });
    const draw = () => { $("#g").innerHTML = grid(cells, { cols: "ABCDEF", last: 12, at: f.cell }); reveal(); };
    draw();
    $(".chips").onclick = (e) => {
      const b = e.target.closest("button"); if (!b) return;
      if (!f.bad.includes(+b.dataset.n)) { first = false; b.classList.add("ok"); b.disabled = true; $(".fb").innerHTML = say(false, "That part is fine", esc(f.hint)); return tell("That part is fine"); }
      b.classList.add("hit"); f.bad.forEach((n) => $(`.chips [data-n="${n}"]`).classList.add("hit")); document.querySelectorAll(".chips button").forEach((x) => { x.disabled = true; });
      $(".fb").innerHTML = ""; tell("Found it. Now repair it.");
      $("#fix").innerHTML = `<form class="fx"><label for="fx">${f.cell}</label><input id="fx" autocomplete="off" autocapitalize="characters" spellcheck="false"><button class="go">${f.copy ? "Enter" : "Repair"}</button></form>${f.copy ? `<div class="row"><button class="quiet" id="copy">Copy down to row 5</button><button class="go" id="test">Test the repair</button></div>` : ""}`;
      const box = $("#fx"); box.value = cells[f.cell]; box.focus({ preventScroll: true });
      const enter = () => { cells[f.cell] = tidy(box.value); draw(); };
      const test = () => {
        enter(); const bad = verify(cells, f);
        if (bad) { first = false; $(".fb").innerHTML = say(false, "Not yet", esc(bad)); return tell("Not yet"); }
        record(f.o, first); $("#fix").innerHTML = `<p class="formula">${f.cell} ${paint(cells[f.cell])}</p>`;
        const left = FAULTS.length - i - 1;
        $(".fb").innerHTML = say(true, left ? `Repaired. ${left} to go.` : "Every fault is repaired", `${esc(f.y)} It also passed with different numbers.`) + `<div class="row"><button class="go">${left ? "Next fault" : "Try exam practice"}</button></div>`;
        tell("Repaired"); $(".fb .go").onclick = () => fault(i + 1, cells); $(".fb .go").focus({ preventScroll: true }); $(".fb").scrollIntoView({ block: "nearest" });
      };
      $(".fx").onsubmit = (z) => { z.preventDefault(); if (!f.copy) return test(); enter(); $(".fb").innerHTML = ""; try { evaluate(cells, f.cell); } catch (x) { $(".fb").innerHTML = say(false, `${f.cell} has a mistake`, esc(x.message) + "."); } };
      if (f.copy) { $("#copy").onclick = () => { enter(); rows.slice(1).forEach((r) => { cells[f.cell[0] + r] = shift(cells[f.cell], r - 2); }); draw(); tell("Copied down to row 5"); }; $("#test").onclick = test; }
    };
  }

  /* ---------- part 3: write it yourself, marked part by part ---------- */
  function write(i, got) {
    const t = WRITE[i], total = WRITE.reduce((a, x) => a + x.parts.length, 0);
    if (!t) return finish("repair", got === total ? "The stall is ready, with full marks" : "The stall is ready", `You repaired seven formulas and scored <b>${got} of ${total}</b> on the exam practice. The habit to keep: when a sheet looks right, change a number and see if it is still right.`, ["5.3", "5.5"]);
    show(`<h1>Now write one yourself</h1><p class="small">Exam practice ${i + 1} of ${WRITE.length}. ${t.parts.length} marks. No hints this time. Original question, not from a past paper.</p><p>${esc(t.q)}</p><form class="fx"><label for="fx" class="sr">Your formula</label><input id="fx" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="="><button class="go">Mark it</button></form><div class="fb"></div>`, { wide: true });
    $("#fx").focus({ preventScroll: true });
    $(".fx").onsubmit = (e) => {
      e.preventDefault(); const mine = tidy($("#fx").value); if (!mine || $("#fx").disabled) return;
      const res = score(t, mine), n = res.filter((x) => x[1]).length, full = n === res.length;
      $("#fx").disabled = true; $(".fx .go").hidden = true; record(t.o, full);
      $(".fb").innerHTML = `<div class="say ${full ? "good" : "bad"}"><b>${n} of ${res.length} marks</b><ul class="marks">${res.map(([name, ok]) => `<li class="${ok ? "yes" : "no"}">${ok ? "Got it" : "Missed"}: ${esc(name)}</li>`).join("")}</ul></div>${full ? "" : `<p>One full answer: <span class="formula">${paint(t.model)}</span></p>`}<div class="row"><button class="go">${i + 1 < WRITE.length ? "Next question" : "Finish"}</button></div>`;
      tell(`${n} of ${res.length} marks`); $(".fb .go").onclick = () => write(i + 1, got + n); $(".fb .go").focus({ preventScroll: true });
    };
  }

  return () => {
    show(`<h1>Fix the market stall</h1><p>Your class sells lunch at the market in St. George's to pay for a trip. Someone typed the sales sheet in a hurry, and it is full of mistakes.</p><p>First you'll predict what happens when a formula is copied. Then you'll repair seven faults before the stall opens.</p><div class="row"><button class="go">Open the sheet</button><button class="quiet">Back to the island</button></div>`);
    $(".go").onclick = () => predict(); $(".quiet").onclick = home;
  };
}
