import { state, record, reset, save, pick, mix, seen, objectives, questions } from "./store.js";
import { createWorld } from "./world.js";
import { evaluate, shift, tidy } from "./sheet.js";
import { createRepair } from "./repair.js";
import { createStage } from "./stage.js";
import { createLab } from "./lab.js";
import STILL_NAMES from "./stills.json";
import { EXAM_NOTE } from "../content/exam-note";

/** Builds the game inside the page's markup. Call once per page load. */
export function start() {

const STILLS = Object.fromEntries(STILL_NAMES.map((n) => [n, `/island/${n}.webp`]));
const $ = (s, el = document) => el.querySelector(s), panel = $("#panel"), pinBox = $("#pins");
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const tell = (s) => { $("#live").textContent = s; };
const label = Object.fromEntries(objectives.map((o) => [o.objective_id, o.label]));
let world = null, stage = null, lite = false, token = 0;
try { world = createWorld($("#world")); } catch { lite = true; }

/** The lab room is built the first time someone goes in, so the island still opens quickly. */
function getStage() { if (!world || lite) return null; stage ||= createStage($("#world"), $("#tags")); world.visit(stage); return stage; }
function show(html, { wide = false, map = false, lab = false } = {}) {
  token++; $(".dg").classList.toggle("inlab", lab); if (!lab) world?.visit(null); panel.className = wide ? "wide" : ""; panel.innerHTML = `<div class="inner">${html}</div>`; panel.scrollTop = 0;
  world?.run(!lite && !wide); pinBox.innerHTML = ""; if (world) world.pins.length = 0;
  if (map && world && !lite) for (const m of MISSIONS) {
    const b = document.createElement("button"); b.textContent = m.pin; b.onclick = m.start; pinBox.append(b); world.pins.push({ el: b, pos: world.pinSpots[m.id] });
  }
  panel.focus({ preventScroll: true });
}
const say = (good, title, text) => `<div class="say ${good ? "good" : "bad"}"><b>${title}</b>${text}</div>`;

/* ---------- one question, used everywhere ---------- */
function ask(box, q, done) {
  let first = true;
  const opts = mix([q.a, ...q.w]);
  box.innerHTML = `<h2>${esc(q.q)}</h2><div class="opts">${opts.map((o, i) => `<button class="opt" data-i="${i}">${esc(o)}</button>`).join("")}</div><div class="fb"></div>`;
  box.onclick = (e) => {
    const b = e.target.closest(".opt"); if (!b || b.disabled) return;
    const right = opts[b.dataset.i] === q.a;
    if (!right && q.why && !q.once) { first = false; b.classList.add("wrong"); b.disabled = true; $(".fb", box).innerHTML = say(false, "Not that one", esc(q.why[opts[b.dataset.i]] || "Try another.")); q.miss?.(); tell(`Not that one. ${q.why[opts[b.dataset.i]] || "Try another."}`); return; }
    if (!right) { first = false; b.classList.add("wrong"); }
    box.querySelectorAll(".opt").forEach((x) => { x.disabled = true; if (opts[x.dataset.i] === q.a) x.classList.add("right"); });
    record(q.o, first); seen(q);
    $(".fb", box).innerHTML = say(right, first ? "Correct" : right ? "Yes, that works" : "The answer is " + esc(q.a), esc(q.y || "")) + `<div class="row"><button class="go">${q.next || "Next question"}</button></div>`;
    tell(first ? "Correct" : right ? "Yes, that works" : `The answer is ${q.a}`); $(".go", box).onclick = () => done(first); $(".go", box).focus({ preventScroll: true }); $(".fb", box).scrollIntoView({ block: "nearest" });
  };
}

/* ---------- mission 1: the network ---------- */
const HOPS = [
  { at: "phone", to: "router", o: "2.2", q: "Your photo is on your phone in Sauteurs. What should carry it to the router in the next room?", a: "Wi-Fi", w: ["Fibre optic cable", "Infrared"], next: "Send it to the router",
    y: "Wi-Fi uses radio waves, so it passes through most indoor walls and needs no cable.", why: { "Fibre optic cable": "Fibre is fast, but your phone has no socket for it.", Infrared: "Infrared needs a clear line of sight. The wall blocks it." } },
  { at: "router", to: "modem", o: "2.2", q: "The photo must leave your home network. What did the router just decide?", a: "Which network to send the data to next", w: ["Which colours the photo should have", "Whether the photo is any good"], next: "Send it to the modem",
    y: "A router joins networks and chooses where data goes next. A switch only links devices inside one network.", why: { "Which colours the photo should have": "That is the job of an image editor. Routers look at addresses.", "Whether the photo is any good": "Routers pass data on. They don't judge what is in it." } },
  { at: "modem", to: "exchange", o: "2.2", q: "Your provider's line carries a different kind of signal from your home network. What does the modem do?", a: "Converts between the two kinds of signal", w: ["Stores the photo for next year", "Prints the photo"], next: "Send it to the provider",
    y: "The modem changes the signal so that it can travel on the provider's line, and changes replies back.", why: { "Stores the photo for next year": "That would be storage, such as a hard disk or a cloud account.", "Prints the photo": "That would be a printer." } },
  { at: "exchange", to: "server", o: "2.2", q: "The photo has reached your provider near St. George's. What is the best way to carry it across the Atlantic?", a: "Undersea fibre optic cable", w: ["Satellite", "Twisted pair cable"], next: "Cross the Atlantic",
    y: "Fibre carries huge amounts of data as light, with little delay. Most traffic between continents travels this way.", why: { Satellite: "It would work, and it helps after a hurricane. But it carries less data, often with more delay. There is a better everyday choice.", "Twisted pair cable": "Signals in twisted pair fade after a short distance. It suits a building, not an ocean." } },
  { at: "server", o: "2.4", q: "The photo has arrived in London. Which computer stores the school's web page and sends it to visitors?", a: "Web server", w: ["Web browser", "Bar code reader"], next: "Finish the journey",
    y: "The server stores and sends pages. The browser on each visitor's device asks for them and displays them.", why: { "Web browser": "The browser is on the visitor's device. It asks for the page.", "Bar code reader": "That is an input device in a shop." } },
];
const STOPS = ["Phone", "Router", "Modem", "Provider", "Web server"];
function network(i = -1) {
  if (i < 0) {
    show(`<h1>Follow the photo</h1><p>You are in Sauteurs. You post a photo of the school fair to the school's website, which is kept on a computer in London.</p><p>Get it there. At each stop, choose what happens next.</p><p class="small">The route is simplified. Real data is split into packets and passes through many more routers.</p><div class="row"><button class="go">Start the journey</button><button class="quiet">Back to the island</button></div>`);
    world?.place("phone"); $(".go").onclick = () => network(0); $(".quiet").onclick = home; return;
  }
  const h = HOPS[i];
  show(`<ol class="route">${STOPS.map((s, n) => `<li class="${n < i ? "past" : n === i ? "now" : ""}">${s}</li>`).join("")}</ol><div id="q"></div>`);
  world?.place(h.at);
  ask($("#q"), { ...h, miss: () => world?.bounce(h.to) }, async () => {
    if (!h.to) return finish("net", "The photo is live", "It went by radio to the router, through the modem to the provider, under the Atlantic as light, and into a web server. You uploaded it. When your aunt in London opens the page, she downloads it.", "2");
    const mine = token; $("#q").innerHTML = `<h2>On its way to ${h.to === "server" ? "London" : "the " + STOPS[i + 1].toLowerCase()}</h2>${h.to === "server" ? "<p>Watch the yellow line. That is the cable on the sea floor.</p>" : ""}`;
    if (world && !lite) await world.send(h.to); if (mine === token) network(i + 1);
  });
}
function finish(id, title, text, section) {
  state.done[id] = 1; save();
  show(`<h1>${title}</h1><p>${text}</p><p>You have <b>${state.points} points</b>.</p><div class="row"><button class="go">Answer 5 questions on this</button><button class="quiet">Back to the island</button></div>`);
  $(".go").onclick = () => practice(section); $(".quiet").onclick = home;
}

/* ---------- mission 2: trace tables ---------- */
const L1 = ["total = 0", "FOR bag = 1 TO 4", "  READ weight", "  IF weight >= 10 THEN", "    total = total + weight", "  ENDIF", "ENDFOR", "PRINT total"];
const L2 = ["stock = 20", "trips = 0", "WHILE stock >= 6", "  stock = stock - 6", "  trips = trips + 1", "ENDWHILE", "PRINT trips"];
const bags = [12, 8, 10, 15];
function levelOne() {
  const s = [{ on: 0, say: "The running total starts at 0." }]; let total = 0;
  bags.forEach((w, i) => { s.push({ on: 1, bag: i, say: `Bag ${i + 1} of 4.` }, { on: 2, bag: i, say: `The scale reads ${w} kg.` }, { on: 3, bag: i, say: "Is the weight 10 or more?" }); if (w >= 10) total += w; s.push({ on: w >= 10 ? 4 : 5, bag: i, ask: { total }, row: [i + 1, w, total], help: w >= 10 ? `The condition is true, so add ${w} to the old total.` : "The condition is false, so line 5 is skipped and the total stays the same." }); });
  return [...s, { on: 7, bag: 4, say: `The program prints ${total}.` }];
}
function levelTwo() {
  const s = [{ on: 0, left: 20, say: "There are 20 sacks to move." }, { on: 1, left: 20, say: "No trips yet." }]; let stock = 20, trips = 0;
  while (stock >= 6) { s.push({ on: 2, left: stock, say: `Is ${stock} at least 6? Yes, so go into the loop.` }); stock -= 6; s.push({ on: 3, left: stock + 6, ask: { stock }, help: "Take 6 from the old stock." }); trips++; s.push({ on: 4, left: stock, ask: { trips }, row: [stock, trips], help: "Add 1 to the old number of trips." }); }
  return [...s, { on: 2, left: stock, say: `Is ${stock} at least 6? No, so the loop ends.` }, { on: 6, left: stock, say: `The program prints ${trips}. ${stock} sacks are left behind.` }];
}
function trace(level = 0) {
  if (!level) {
    show(`<h1>Run the nutmeg station</h1><p>A machine in Gouyave weighs bags of nutmeg. You are the computer: follow its instructions one line at a time and record what changes.</p><p>That record is a <b>trace table</b>. It is how you test an algorithm before writing any code.</p><div class="row"><button class="go">Start the machine</button><button class="quiet">Back to the island</button></div>`);
    $(".go").onclick = () => trace(1); $(".quiet").onclick = home; return;
  }
  if (level === 3) return bug();
  const one = level === 1, code = one ? L1 : L2, steps = one ? levelOne() : levelTwo(), rows = []; let i = -1, first = true;
  show(`<h1>${one ? "Weigh four bags" : "Load the truck"}</h1><p>${one ? "Only bags of 10 kg or more are added to the total." : "The truck takes exactly 6 sacks on each trip, and never leaves part-full."}</p><div class="two"><div><div class="stage"></div><div class="code">${code.map((c) => `<div>${esc(c)}</div>`).join("")}</div></div><div><table class="trace"><thead><tr>${(one ? ["bag", "weight", "total"] : ["stock", "trips"]).map((x) => `<th>${x}</th>`).join("")}</tr></thead><tbody></tbody></table><div id="do"></div></div></div>`, { wide: true });
  const draw = () => {
    const s = steps[i] || {}; panel.querySelectorAll(".code div").forEach((d, n) => d.classList.toggle("on", n === s.on));
    $(".stage").innerHTML = one ? bags.map((w, n) => `<div class="bag ${n === s.bag ? "now" : n < s.bag ? (w >= 10 ? "kept" : "skip") : ""}">${n < s.bag || (n === s.bag && s.on > 1) ? w : "?"}</div>`).join("") : Array.from({ length: 20 }, (_, n) => `<div class="sack ${n >= (s.left ?? 20) ? "gone" : ""}"></div>`).join("");
    $("tbody").innerHTML = (one ? "<tr><td></td><td></td><td>0</td></tr>" : "<tr><td>20</td><td>0</td></tr>") + rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("");
  };
  const next = () => {
    i++; const s = steps[i]; first = true;
    if (!s) return trace(level + 1);
    draw(); const box = $("#do");
    if (!s.ask) { box.innerHTML = `<p>${s.say}</p><button class="go">${i === steps.length - 1 ? "Next level" : "Run the next line"}</button>`; $(".go", box).onclick = next; $(".go", box).focus({ preventScroll: true }); return; }
    const [name, val] = Object.entries(s.ask)[0];
    box.innerHTML = `<form><label for="v"><b>What is ${name} now?</b></label><div class="row"><input id="v" inputmode="numeric" autocomplete="off" size="6"><button class="go">Record it</button></div></form><div class="fb"></div>`;
    $("#v").focus({ preventScroll: true });
    $("form", box).onsubmit = (e) => {
      e.preventDefault(); const v = $("#v").value.trim(); if (v === "") return;
      if (Number(v) !== val) { first = false; $(".fb", box).innerHTML = say(false, `Not ${esc(v)}`, s.help); tell("Not yet"); $("#v").select(); return; }
      record("7.7", first); if (s.row) rows.push(s.row); tell("Correct"); next();
    };
  };
  draw(); $("#do").innerHTML = `<button class="go">Run the first line</button>`; $("#do .go").onclick = next;
}
function bug() {
  const code = [...L1]; code[3] = "  IF weight > 10 THEN"; let first = true;
  show(`<h1>Find the fault</h1><p>Someone changed the program. It should add every bag of <b>10 kg or more</b>. With bags of 12, 8, 10 and 15 it should print 37, but it prints 27.</p><p>Select the line that is wrong.</p><div class="code">${code.map((c, n) => `<button data-n="${n}">${esc(c)}</button>`).join("")}</div><div class="fb"></div>`, { wide: true });
  $(".code").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.n !== "3") { first = false; $(".fb").innerHTML = say(false, "That line is fine", "The answer is 10 too small. Which bag weighs exactly 10, and which line decides whether it counts?"); return; }
    b.classList.add("on"); $(".code").onclick = null; record("8.3", first);
    $(".fb").innerHTML = say(true, "Found it", "The symbol > leaves out a bag of exactly 10 kg. It should be >=. The program runs but gives a wrong answer, so this is a <b>logic error</b>. Testing with a value right on the limit is how you catch it.") + `<div class="row"><button class="go">Finish</button></div>`;
    $(".fb .go").onclick = () => finish("trace", "The station is running", "You traced a FOR loop and a WHILE loop, then used a boundary value to find a logic error.", "7"); $(".fb .go").focus();
  };
}

/* ---------- mission 3: spreadsheet ---------- */
const START = { A1: "Item", B1: "Boxes", C1: "Cost per box", D1: "Cost", E1: "Freight", A2: "Water", B2: "40", C2: "12", A3: "Tarpaulins", B3: "15", C3: "60", A4: "Rice", B4: "25", C4: "30", A5: "First aid kits", B5: "10", C5: "45", A7: "Total cost", A8: "Items under 20 boxes", A9: "Freight per box", B9: "2" };
const four = [2, 3, 4, 5], v = (c, id) => evaluate(c, id);
const TASKS = [
  { t: "In D2, work out the cost of the water: boxes times cost per box.", o: "5.4", cells: ["D2"], want: (c) => ({ D2: v(c, "B2") * v(c, "C2") }), hint: "Start with =, then use the cell names and * to multiply." },
  { t: "Copy D2 down to D5, so every item has a cost.", o: "5.5", cells: ["D2", "D3", "D4", "D5"], want: (c) => Object.fromEntries(four.map((r) => ["D" + r, v(c, "B" + r) * v(c, "C" + r)])), hint: "Select D2, then use Copy down." },
  { t: "In D7, add up all four costs with a function.", o: "5.3", cells: ["D7"], want: (c) => ({ D7: four.reduce((a, r) => a + v(c, "B" + r) * v(c, "C" + r), 0) }), hint: "Use SUM with the range from D2 to D5." },
  { t: "Each box costs the amount in B9 to ship. Fill E2 to E5 with the freight for each item.", o: "5.5", cells: ["E2", "E3", "E4", "E5"], want: (c) => Object.fromEntries(four.map((r) => ["E" + r, v(c, "B" + r) * v(c, "B9")])), hint: "Write one formula in E2, then copy it down. If the copies go wrong, look at what happened to B9. A $ locks a reference: $B$9." },
  { t: "In B8, count how many items have fewer than 20 boxes.", o: "5.3", cells: ["B8"], want: (c) => ({ B8: four.filter((r) => v(c, "B" + r) < 20).length }), hint: "COUNTIF needs a range, then a condition in quotation marks, such as \"<20\"." },
];
function check(cells, task) {
  for (const id of task.cells) if (!cells[id]) return `${id} is still empty. ${task.hint}`;
  // Mark twice: once as shown, once with changed inputs, so typed-in answers don't pass.
  const other = { ...cells, B2: "7", B3: "33", B4: "19", B5: "52", C2: "3", C3: "8", C4: "5", C5: "11", B9: "4" };
  for (const [n, c] of [cells, other].entries()) {
    const want = task.want(c);
    for (const id of task.cells) { let got; try { got = v(c, id); } catch (e) { return `${id}: ${e.message}.`; }
      if (!Number.isFinite(got) || Math.abs(got - want[id]) > 1e-9) return n ? `${id} shows the right number now, but it would be wrong if the boxes or prices changed. Use cell names, not typed numbers.` : `${id} should not be ${got === "" ? "blank" : got}. ${task.hint}`; }
  }
  return "";
}
function sheet(go) {
  if (!go) {
    show(`<h1>Pack the relief boat</h1><p>A storm has passed and Carriacou needs supplies. The relief office in Grenville has a list, but nobody has worked out the costs.</p><p>Build the spreadsheet with real formulas. We'll change the prices secretly to test that it still works.</p><div class="row"><button class="go">Open the spreadsheet</button><button class="quiet">Back to the island</button></div>`);
    $(".go").onclick = () => sheet(true); $(".quiet").onclick = home; return;
  }
  const cells = { ...START }; let sel = "D2", n = 0, first = true;
  show(`<h1>Relief supplies</h1><div class="two"><div><p class="tasknow"></p><form class="fx"><label for="fx"></label><input id="fx" autocomplete="off" autocapitalize="characters" spellcheck="false"><button class="go">Enter</button></form><div class="sheetwrap"><table class="sheet"></table></div><div class="row"><button class="quiet" id="copy">Copy down to row 5</button></div></div><div><ol class="tasks"></ol><div class="fb"></div><div class="row"><button class="go" id="check">Check my work</button><button class="quiet" id="hint">Show a hint</button></div></div></div>`, { wide: true });
  const draw = (keep) => {
    $(".sheet").innerHTML = `<tr><th></th>${[..."ABCDE"].map((c) => `<th>${c}</th>`).join("")}</tr>` + Array.from({ length: 9 }, (_, i) => `<tr><th>${i + 1}</th>${[..."ABCDE"].map((c) => {
      const id = c + (i + 1); let x, bad = ""; try { x = v(cells, id); } catch (z) { x = z.code || "#ERROR!"; bad = "err"; }
      const num = typeof x === "number"; if (num) x = +x.toFixed(2);
      return `<td class="${num ? "num" : ""} ${bad} ${id === sel ? "sel" : ""} ${TASKS[n]?.cells.includes(id) ? "want" : ""}"><button data-id="${id}" aria-label="${id}, ${esc(x === "" ? "empty" : x)}">${esc(x)}</button></td>`; }).join("")}</tr>`).join("");
    $(".tasks").innerHTML = TASKS.map((t, i) => `<li class="${i < n ? "done" : i === n ? "now" : ""}">${t.t}</li>`).join("");
    $(".tasknow").textContent = TASKS[n].t; $(".fx label").textContent = sel; if (!keep) $("#fx").value = cells[sel] || ""; $("#fx").disabled = !!START[sel]; $("#copy").disabled = !/^[DE][2-4]$/.test(sel) || !cells[sel];
  };
  const enter = () => { if (START[sel]) return; const t = tidy($("#fx").value); if (t) cells[sel] = t; else delete cells[sel]; draw(); };
  $(".sheet").onclick = (e) => { const b = e.target.closest("[data-id]"); if (!b) return; if ($("#fx").value.trim() !== (cells[sel] || "")) enter(); sel = b.dataset.id; draw(); if (!START[sel]) $("#fx").focus({ preventScroll: true }); };
  $(".fx").onsubmit = (e) => { e.preventDefault(); enter(); try { v(cells, sel); $(".fb").innerHTML = ""; } catch (x) { $(".fb").innerHTML = say(false, `${sel} has a mistake`, esc(x.message) + "."); } };
  $("#copy").onclick = () => { enter(); if (!cells[sel]) return; const c = sel[0], r = +sel[1]; for (let k = r + 1; k <= 5; k++) cells[c + k] = cells[sel][0] === "=" ? shift(cells[sel], k - r) : cells[sel]; draw(); tell("Copied down to row 5"); };
  $("#hint").onclick = () => { first = false; $(".fb").innerHTML = `<div class="say">${esc(TASKS[n].hint)}</div>`; };
  $("#check").onclick = () => {
    enter(); const bad = check(cells, TASKS[n]);
    if (bad) { first = false; $(".fb").innerHTML = say(false, "Not yet", esc(bad)); return tell("Not yet"); }
    record(TASKS[n].o, first); first = true; n++;
    if (n === TASKS.length) return finish("sheet", "The boat can sail", "Your formulas kept working when we changed the boxes, prices and freight rate. That is why spreadsheets use cell names in place of typed numbers.", "5");
    sel = TASKS[n].cells[0]; draw(); $(".fb").innerHTML = say(true, "That works", "It also passed with different numbers. Go on to the next task."); tell("Correct. Next task.");
  };
  draw();
}

/* ---------- practice and progress ---------- */
const sections = [...new Map(objectives.map((o) => [String(o.section), o.section_name]))];
function practice(sec, bey = false) {
  if (!sec) {
    show(`<h1>Practise</h1><p>Five questions at a time. Topics you missed come back first.</p><p><label for="sec">Topic</label><br><select id="sec"><option value="all">All topics</option>${sections.map(([n, s]) => `<option value="${n}">${n}. ${esc(s)}</option>`).join("")}</select></p><p><label><input type="checkbox" id="bey" style="min-height:0;width:20px;height:20px;vertical-align:-4px"> Include questions beyond the syllabus</label></p><div class="row"><button class="go">Start</button></div>`);
    $(".go").onclick = () => practice($("#sec").value, $("#bey").checked); return;
  }
  world?.home(); run(pick(sec, bey), () => practice(sec, bey), "Five more");
}
function run(set, more, moreText) {
  let i = 0, ok = 0;
  const step = () => {
    if (i === set.length) {
      show(`<h1>${ok} of ${set.length} on the first try</h1><p>${ok === set.length ? "These topics will come back in a few days, to check that they stuck." : "The ones you missed will come back first next time."}</p><div class="row"><button class="go">${moreText}</button><button class="quiet">See my progress</button></div>`);
      $(".go").onclick = more; $(".quiet").onclick = progress; return;
    }
    const q = set[i]; show(`<p class="small">Question ${i + 1} of ${set.length}. ${esc(label[q.o])}${q.b ? " (beyond the syllabus)" : ""}</p><div id="q"></div>`);
    ask($("#q"), { ...q, next: i === set.length - 1 ? "See my score" : "Next question" }, (first) => { ok += first; i++; step(); });
  };
  step();
}
function progress() {
  const seen = Object.values(state.m).filter((m) => m.l > 0).length;
  show(`<h1>Your progress</h1><p>You have <b>${state.points} points</b> for effort. You have started <b>${seen} of ${objectives.length}</b> syllabus objectives.</p><p class="small">Bars rise when you answer correctly on the first try, on different days. They fall when you miss one. Progress is kept in this browser only.</p>${sections.map(([n, s]) => `<h3>${n}. ${esc(s)}</h3><ul class="grid">${objectives.filter((o) => String(o.section) === n).map((o) => { const l = state.m[o.objective_id]?.l || 0; return `<li><span class="dots" role="img" aria-label="${l} of 4">${[1, 2, 3, 4].map((k) => `<i class="${k <= l ? "f" : ""}"></i>`).join("")}</span>${esc(o.label)}</li>`; }).join("")}</ul>`).join("")}<div class="row"><button class="go">Practise</button><button class="quiet">Clear my progress</button></div>`, { wide: true });
  $(".go").onclick = () => practice(); let sure = false;
  $(".quiet").onclick = (e) => { if (!sure) { sure = true; e.target.textContent = "Select again to clear everything"; return; } reset(); progress(); };
}
const repair = createRepair({ $, esc, tell, show, say, ask, record, finish, home });
const lab = createLab({ $, esc, tell, show, say, mix, state, save, record, home, getStage, stills: STILLS, quiz: (ids, back) => { world?.home(); run(questions.filter((q) => ids.includes(q.id)), back, "Back to the lab"); } });
const MISSIONS = [
  { id: "lab", pin: "Computer lab", colour: "#0d6c82", b: "Open the computer lab", s: "Hardware: see inside five machines", start: () => lab() },
  { id: "net", pin: "Follow the photo", colour: "#ffc531", b: "Follow the photo", s: "Networks: Sauteurs to London", start: () => network() },
  { id: "trace", pin: "Nutmeg station", colour: "#c62b43", b: "Run the nutmeg station", s: "Algorithms and trace tables", start: () => trace() },
  { id: "sheet", pin: "Relief office", colour: "#2ba7b8", b: "Pack the relief boat", s: "Spreadsheets and formulas", start: () => sheet() },
  { id: "repair", pin: "Market stall", colour: "#23783f", b: "Fix the market stall", s: "Spreadsheet functions and copying", start: () => repair() },
];
function home() {
  show(`<h1>Learn ICT by keeping an island running</h1><p class="small">First version. ${questions.length} questions, not yet checked by a teacher. ${EXAM_NOTE}</p><p>Pick a job. Each one teaches part of the CSEC Information Technology syllabus.</p><ul class="missions">${MISSIONS.map((m, i) => `<li><button data-i="${i}"><i style="background:${m.colour}"></i><b>${m.b}</b><em>${state.done[m.id] ? "Done" : ""}</em><span>${m.s}</span></button></li>`).join("")}</ul><button class="go">Practise 5 questions</button>`, { map: true });
  world?.home(); $(".missions").onclick = (e) => { const b = e.target.closest("button"); if (b) MISSIONS[b.dataset.i].start(); }; $(".go").onclick = () => practice("all");
}
$("#brand").onclick = home;
document.querySelectorAll("[data-go]").forEach((b) => { b.onclick = () => (b.dataset.go === "practice" ? practice() : progress()); });
const lit = $("#lite");
const setLite = (x) => { lite = x; $(".dg").classList.toggle("no3d", x); lit.textContent = x ? "3D view" : "2D view"; };
if (!world) lit.hidden = true;
lit.onclick = () => { setLite(!lite); home(); };
setLite(lite); home();
}
