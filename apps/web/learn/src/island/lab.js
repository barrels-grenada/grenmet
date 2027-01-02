// The computer lab: guess, watch, tap the right part, then answer questions.
import { LESSONS, FILES } from "./lab-lessons.js";
const calm = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion:reduce)").matches;
export const cleanWord = (s) => s.toUpperCase().replace(/[^A-Z0-9 ]/g, "").trim().slice(0, 8);

export function createLab({ $, esc, tell, show, say, mix, state, save, record, quiz, home, getStage, stills }) {
  const ctx = { word: "NUTMEG", saved: false, file: 0 }; let stage = null, guessed = {};
  const page = (html) => { show(html, { lab: true }); stage = getStage(); if (stage) { stage.onpick = stage.ontick = null; stage.tag([]); } };
  const still = (key, alt) => (stage ? "" : stills[key] ? `<img class="still3d" alt="${esc(alt)}" src="${stills[key]}">` : "");

  // "board>" puts the label on the right; "head|Head" gives it a shorter name.
  const tagOf = (l, x) => { const [, id, right, short] = x.match(/^(\w+)(>?)(?:\|(.*))?$/); return { id, right: !!right, name: short || l.parts[id][0] }; };
  /** The 2D pictures carry their labels inside the image, so the text alternative lists them. */
  const parts = (l, tags) => (tags?.length ? `. Parts shown: ${tags.map((x) => tagOf(l, x).name).join(", ")}` : "");

  function menu() {
    page(`<h1>Computer lab</h1><p>Five machines, taken apart so that you can see them work. Pick one.</p><ul class="missions">${LESSONS.map((l, i) => `<li><button data-i="${i}"><i style="background:var(--sea)"></i><b>${l.name}</b><em>${state.done["lab-" + l.id] ? "Done" : ""}</em><span>${l.blurb}</span></button></li>`).join("")}</ul><button class="quiet" id="out">Back to the island</button>`);
    $(".missions").onclick = (e) => { const b = e.target.closest("button"); if (b) guess(LESSONS[b.dataset.i]); }; $("#out").onclick = home;
    if (!stage) return; LESSONS.forEach((l) => stage.rest(l.id, 0, ctx)); stage.tag(LESSONS.map((l) => ({ id: l.id, anchor: stage.rigs[l.id].root, html: esc(l.name) }))); stage.focus(null); stage.onpick = (id) => guess(LESSONS.find((l) => l.id === id));
  }
  const crumb = `<button class="crumb">Back to the lab</button>`;

  function guess(l) {
    const g = l.guess, opts = mix([g.a, ...g.w]);
    page(`${crumb}<h1>${l.title}</h1>${still(l.id + "-start", `${l.name}, before you start`)}<h2>First, guess</h2><p>${g.q}</p><div class="opts">${opts.map((o, i) => `<button class="opt" data-i="${i}">${esc(o)}</button>`).join("")}</div>`);
    $(".crumb").onclick = menu; $(".opts").onclick = (e) => { const b = e.target.closest(".opt"); if (b) { guessed[l.id] = opts[b.dataset.i]; watch(l); } };
    if (stage) { stage.focus(l.id); stage.look(l.steps[0].view); stage.pose(0, 0, ctx); stage.onpick = (id) => name(l, id); }
  }
  /** Says what a tapped part is, on the picture and to screen readers. */
  function name(l, id, tone = "") { const p = l.parts[id]; if (!p || !stage) return; stage.tag([{ id, tone, html: `<b>${esc(p[0])}</b><span>${esc(p[1])}</span>` }]); tell(`${p[0]}. ${p[1]}`); }

  function watch(l, from = 0) {
    const n = l.steps.length; let i = -1, t = from, hold = 0, playing = false, waiting = false, slow = false;
    page(`${crumb}<div id="step"></div><div id="need"></div><div class="player"><input type="range" id="scrub" min="0" max="${n}" step="0.01" aria-label="Position in the animation"><div class="row"><button class="quiet" id="prev">Back</button><button class="quiet" id="play">Pause</button><button class="go" id="next">Next</button><label class="slow"><input type="checkbox" id="slow"> Slow motion</label></div></div>`);
    if (!stage) for (const id of ["#scrub", "#play", ".slow"]) $(id).hidden = true;
    $("#scrub").style.setProperty("--n", n); $(".crumb").onclick = menu;
    const s = () => l.steps[i], text = () => (s().after && !waiting ? s().after(ctx) : (!stage && s().flat) || s().p);
    const words = () => {
      const variant = l.id === "memory" && i > 2 && ctx.saved ? "-saved" : "";
      $("#step").innerHTML = `<p class="small">Step ${i + 1} of ${n}</p><h2>${s().t}</h2>${still(`${l.id}-${i}${variant}`, `Picture of this step: ${s().t}${parts(l, s().tags)}`)}<p>${waiting ? s().ask : text()}</p>${s().again && !waiting ? `<button class="quiet" id="other">Try it ${ctx.saved ? "without saving" : "with saving"}</button>` : ""}${i === n - 1 && l.note ? `<p class="small">${l.note}</p>` : ""}`;
      const o = $("#other"); if (o) o.onclick = () => { ctx.saved = !ctx.saved; open(3, true); };
      $("#next").textContent = i === n - 1 ? "Finish" : "Next"; $("#next").hidden = $("#play").hidden = waiting || !stage; $("#next").hidden = waiting; $("#prev").disabled = !i;
    };
    const labels = () => stage?.tag(s().tags.map((x) => { const { name: label, ...tag } = tagOf(l, x); return { ...tag, html: esc(label) }; }));
    const button = () => { const b = $("#play"), over = t >= i + 1; b.textContent = playing && !over ? "Pause" : over ? "Play again" : "Play"; };
    function open(k, chosen) {
      i = k; t = k; hold = 0; waiting = !!s().need && !chosen && (!!stage || s().need === "save"); // the 2D pictures show one word and one file
      $("#need").innerHTML = "";
      stage?.look(s().view); labels(); playing = !waiting; if (calm && !waiting) t = k + 1;
      words(); if (waiting) needs(); tell(`${s().t}. ${waiting ? s().ask : text()}`); button(); $("#panel").scrollTop = 0; stage?.relayout();
    }
    function needs() {
      const box = $("#need"), go = () => open(i, true);
      if (s().need === "word") { box.innerHTML = `<form class="row"><label class="sr" for="word">Word, up to 8 letters</label><input id="word" maxlength="8" size="9" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${esc(ctx.word)}"><button class="go">Use this word</button></form>`; $("form", box).onsubmit = (e) => { e.preventDefault(); ctx.word = cleanWord($("#word").value) || "NUTMEG"; $("#word").blur(); go(); }; }
      if (s().need === "save") { box.innerHTML = `<div class="row"><button class="go" id="yes">Save it to the disk</button><button class="quiet" id="no">Don't save</button></div>`; $("#yes").onclick = () => { ctx.saved = true; go(); }; $("#no").onclick = () => { ctx.saved = false; go(); }; }
      if (s().need === "file") { box.innerHTML = `<div class="row">${FILES.map((f, k) => `<button class="quiet file" data-k="${k}" style="--c:#${f.c.toString(16).padStart(6, "0")}">${f.name}</button>`).join("")}</div>`; box.onclick = (e) => { const b = e.target.closest("[data-k]"); if (b) { ctx.file = +b.dataset.k; box.onclick = null; go(); } }; }
    }
    $("#next").onclick = () => (i < n - 1 ? open(i + 1) : recap(l)); $("#prev").onclick = () => open(i - 1);
    $("#play").onclick = () => { if (t >= i + 1) { t = i; hold = 0; playing = true; } else playing = !playing; button(); };
    $("#slow").onchange = (e) => { slow = e.target.checked; };
    $("#scrub").oninput = (e) => {
      t = +e.target.value; hold = 0; playing = false; const k = Math.min(n - 1, Math.floor(t)), was = waiting; waiting = false;
      if (k !== i || was) { i = k; $("#need").innerHTML = ""; stage.look(s().view); labels(); words(); } button();
    };
    if (stage) {
      stage.onpick = (id) => { name(l, id); };
      stage.ontick = (dt) => {
        const step = dt * (slow ? .3 : 1);
        if (playing) { if (t < i + 1) { t = Math.min(i + 1, t + step / s().secs); if (t >= i + 1) button(); } else if (s().loop && !calm) hold += step; }
        stage.pose(t, hold, ctx); const r = $("#scrub"); if (r && document.activeElement !== r || playing) { r.value = t; } r?.style.setProperty("--at", t / n);
      };
    }
    open(from);
  }

  function recap(l) {
    const g = l.guess, mine = guessed[l.id], right = mine === g.a;
    page(`${crumb}<h1>Your guess</h1>${mine ? `<p>${g.q}</p>${say(right, right ? "You were right: " + esc(g.a) : `You said "${esc(mine)}". It is "${esc(g.a)}"`, esc(g.y))}` : `<p>${g.y}</p>`}<p>Now show what you know, by tapping parts.</p><div class="row"><button class="go">Start</button><button class="quiet">Watch it again</button></div>`);
    $(".crumb").onclick = menu; $(".go").onclick = () => find(l); $(".quiet").onclick = () => watch(l);
    if (stage) { stage.focus(l.id); hands(l); stage.onpick = (id) => name(l, id); }
  }
  const hands = (l) => { stage.look(l.find.view); stage.ontick = () => stage.pose(l.find.at, 0, ctx); };

  function find(l, k = 0, listed = false) {
    const q = l.find.ask[k], ids = Object.keys(l.parts).filter((id) => !["side", "lid", "paper"].includes(id)); let first = true, over = false;
    page(`${crumb}<p class="small">${k + 1} of ${l.find.ask.length}${l.find.lead ? ". " + l.find.lead : ""}</p><h2>${q.q}</h2>${still(l.id + "-find", `${l.name}, with its parts`)}<div class="fb"></div><div id="list"></div>`);
    $(".crumb").onclick = menu;
    const list = () => { listed = true; $("#list").innerHTML = `<div class="opts parts">${ids.map((id) => `<button class="opt" data-id="${id}">${esc(l.parts[id][0])}</button>`).join("")}</div>`; $("#list .opts").onclick = (e) => { const b = e.target.closest(".opt"); if (b) choose(b.dataset.id); }; };
    const choose = (id) => {
      if (over) return; const good = q.a.includes(id), p = l.parts[id]; if (!p) return; const b = $(`#list [data-id="${id}"]`); stage?.react(id, good);
      if (!good) { first = false; name(l, id, "bad"); if (b) { b.classList.add("wrong"); b.disabled = true; } $(".fb").innerHTML = say(false, `That is the ${esc(p[0])}`, esc(p[1]) + " Try another part."); $(".fb").scrollIntoView({ block: "nearest" }); return; }
      over = true; record(q.o, first); name(l, id, "good"); b?.classList.add("right"); $("#list").querySelectorAll(".opt").forEach((x) => { x.disabled = true; });
      $(".fb").innerHTML = say(true, `Yes: ${esc(p[0])}`, esc(q.y)) + `<div class="row"><button class="go">${k + 1 < l.find.ask.length ? "Next" : "Finish"}</button></div>`; $(".fb .go").onclick = () => (k + 1 < l.find.ask.length ? find(l, k + 1, listed) : done(l)); $(".fb .go").focus({ preventScroll: true }); $(".fb").scrollIntoView({ block: "nearest" });
    };
    if (stage) { hands(l); stage.tag([]); stage.onpick = choose; }
    if (!stage || listed) list(); else { $("#list").innerHTML = `<p>Tap the part in the picture. Drag to turn it.</p><button class="quiet">Choose from a list</button>`; $("#list button").onclick = list; }
  }

  function done(l) {
    state.done["lab-" + l.id] = 1; if (LESSONS.every((x) => state.done["lab-" + x.id])) state.done.lab = 1; save();
    const next = LESSONS.find((x) => !state.done["lab-" + x.id]);
    page(`<h1>${l.name}: done</h1><p>${l.end}</p><p>You have <b>${state.points} points</b>.</p><div class="row"><button class="go">Answer ${l.quiz.length} questions on this</button><button class="quiet">${next ? "Next: " + next.name : "Back to the lab"}</button></div>`);
    if (stage) hands(l); $(".go").onclick = () => quiz(l.quiz, menu); $(".quiet").onclick = () => (next ? guess(next) : menu());
  }
  return menu;
}
