// Home page behaviour (progressive enhancement; without this script every app
// is a plain link, and the coming-soon apps are a plain list).
//
// Search: a list of matching apps under the field, as you type.
// Coming soon: the list becomes circles that people push around; the chosen
// circle's entry shows beside them. Nothing moves until it is touched
// (ADR-0087), and with reduced motion the circles jump to their place.
import { createDrag, packCircles, settle, step } from "./circles.mjs";

const WHITESPACE = /\s+/u;
const MAX_RESULTS = 6;
// About five seconds: the circles stop even if they still creep.
const MAX_FRAMES = 300;
// A half-typed name matches nothing for a moment; only a settled one counts.
const EMPTY_AFTER_MS = 1500;

const input = document.getElementById("store-search-input");
const status = document.getElementById("store-search-status");
const results = document.querySelector("[data-search-results]");
const panel = document.querySelector("[data-soon]");
let chooseSoon = () => undefined;
let emptyTimer;
let emptyCounted = false;

// Tells analytics.mjs that a search found no app. No words go with it, and one
// run of misses counts once: a match or an empty field starts the next.
function noteMiss(missed) {
  clearTimeout(emptyTimer);
  if (!missed) {
    emptyCounted = false;
    return;
  }
  if (emptyCounted) return;
  emptyTimer = setTimeout(() => {
    emptyCounted = true;
    window.dispatchEvent(new Event("barrels:search-empty"));
  }, EMPTY_AFTER_MS);
}

// One result: the app's own icon, name and line, and its own link. A
// coming-soon app leads to its entry further down.
function resultLink(item) {
  const link = document.createElement("a");
  link.href = item.dataset.soonId
    ? `#${item.id}`
    : item.querySelector("a").href;
  const icon = document.createElement("span");
  icon.className = `icon ${item.dataset.tone}`;
  // By class: a lead tile's large picture comes before its icon.
  icon.append(item.querySelector("svg.glyph").cloneNode(true));
  const text = document.createElement("span");
  const line = document.createElement("small");
  line.textContent = item.dataset.line;
  text.append(item.dataset.name, line);
  link.append(icon, text);
  link.addEventListener("click", () => {
    results.hidden = true;
    if (item.dataset.soonId) chooseSoon(item.dataset.soonId);
  });
  return link;
}

function search() {
  const query = input.value.trim();
  const words = query.toLowerCase().split(WHITESPACE);
  if (words[0] === "") {
    noteMiss(false);
    results.hidden = true;
    status.textContent = "";
    return;
  }
  const found = [...document.querySelectorAll("[data-search]")].filter((item) =>
    words.every((word) => item.dataset.search.includes(word))
  );
  results.replaceChildren(...found.slice(0, MAX_RESULTS).map(resultLink));
  let message =
    found.length === 1 ? "1 app matches" : `${found.length} apps match`;
  if (found.length === 0) {
    const none = document.createElement("p");
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "search-reset";
    reset.textContent = "See all apps";
    reset.addEventListener("click", () => {
      input.value = "";
      search();
      input.focus();
    });
    const noMatch = `No apps match "${query}".`;
    none.append(`${noMatch} Check the spelling, or `, reset);
    results.append(none);
    message = `${noMatch} Check the spelling, or see all apps.`;
  }
  noteMiss(found.length === 0);
  results.hidden = false;
  if (status.textContent !== message) status.textContent = message;
}

if (input && status && results) {
  const area = input.closest("search");
  input.addEventListener("input", search);
  input.addEventListener("focus", search);
  document.addEventListener("click", (event) => {
    if (!area.contains(event.target)) results.hidden = true;
  });
  area.addEventListener("focusout", (event) => {
    if (event.relatedTarget && !area.contains(event.relatedTarget))
      results.hidden = true;
  });
  area.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || results.hidden) return;
    input.focus();
    results.hidden = true;
  });
}

function setupCircles() {
  const pool = panel.querySelector("[data-soon-circles]");
  const entries = [...panel.querySelectorAll("[data-soon-id]")];
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  let circles = [];
  let width = 0;
  let height = 0;
  let frame = 0;
  const drag = createDrag();

  const buttons = entries.map((entry) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "circle";
    const name = document.createElement("span");
    name.textContent = entry.dataset.name;
    button.append(entry.querySelector("svg.glyph").cloneNode(true), name);
    return button;
  });
  pool.append(...buttons);

  const draw = () => {
    for (const [index, { x, y, r }] of circles.entries()) {
      const { style } = buttons[index];
      style.width = `${r * 2}px`;
      style.height = `${r * 2}px`;
      style.transform = `translate(${x - r}px, ${y - r}px)`;
      style.fontSize = `${Math.max(13, r * 0.26)}px`;
    }
  };
  const move = () => {
    if (calm.matches) {
      settle(circles, width, height, 200);
      draw();
      return;
    }
    if (frame) return;
    let still = 0;
    let frames = 0;
    const next = () => {
      const moved = step(circles, width, height);
      draw();
      still = moved < circles.length * 0.05 ? still + 1 : 0;
      frames = drag.active() ? 0 : frames + 1;
      const done = !drag.active() && (still > 8 || frames > MAX_FRAMES);
      frame = done ? 0 : requestAnimationFrame(next);
    };
    frame = requestAnimationFrame(next);
  };
  const place = () => {
    const { clientWidth, clientHeight } = pool;
    if (clientWidth === 0) return;
    if (clientWidth === width && clientHeight === height) return;
    width = clientWidth;
    height = clientHeight;
    const weights = entries.map((entry) => Number(entry.dataset.weight));
    circles = packCircles(weights, width, height);
    draw();
  };

  chooseSoon = (id) => {
    for (const [index, entry] of entries.entries()) {
      const chosen = entry.dataset.soonId === id;
      entry.classList.toggle("is-chosen", chosen);
      buttons[index].setAttribute("aria-pressed", String(chosen));
    }
  };

  const wire = (button, index) => {
    button.addEventListener("click", (event) => {
      if (!drag.endedBy(event)) chooseSoon(entries[index].dataset.soonId);
    });
    button.addEventListener("pointerdown", (event) => {
      if (!drag.start(circles[index], event)) return;
      // Keeps the release coming here when the pointer leaves the window.
      button.setPointerCapture(event.pointerId);
    });
    button.addEventListener("pointerenter", (event) => {
      if (event.pointerType !== "mouse") return;
      circles[index].over = true;
      move();
    });
    button.addEventListener("pointerleave", () => {
      if (!circles[index].over) return;
      circles[index].over = false;
      move();
    });
  };
  for (const [index, button] of buttons.entries()) wire(button, index);
  window.addEventListener("pointermove", (event) => {
    if (drag.move(event)) move();
  });
  for (const end of ["pointerup", "pointercancel", "lostpointercapture"])
    window.addEventListener(end, (event) => {
      if (drag.release(event)) move();
    });

  // A link to one app (#soon-<id>) opens with that app chosen.
  const linked = entries.find(({ id }) => `#${id}` === location.hash);
  chooseSoon((linked ?? entries[0]).dataset.soonId);
  panel.classList.add("has-circles");
  pool.hidden = false;
  place();
  new ResizeObserver(place).observe(pool);
}

if (panel) setupCircles();
