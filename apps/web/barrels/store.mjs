// Home page behaviour (progressive enhancement; without this script every app
// is a plain link, and the coming-soon apps are a plain list).
//
// Search: a list of matching apps under the field, as you type.
// Coming soon: the list becomes circles that people push around; the chosen
// circle's entry shows beside them. Nothing moves until it is touched
// (ADR-0087), and with reduced motion the circles jump to their place.
import { packCircles, settle, step } from "./circles.mjs";

const WHITESPACE = /\s+/u;
const MAX_RESULTS = 6;
// About five seconds: the circles stop even if they still creep.
const MAX_FRAMES = 300;

const input = document.getElementById("store-search-input");
const status = document.getElementById("store-search-status");
const results = document.querySelector("[data-search-results]");
const panel = document.querySelector("[data-soon]");
let chooseSoon = () => undefined;

// One result: the app's own icon, name and line, and its own link. A
// coming-soon app leads to its entry further down.
function resultLink(item) {
  const link = document.createElement("a");
  link.href = item.dataset.soonId
    ? `#${item.id}`
    : item.querySelector("a").href;
  const icon = document.createElement("span");
  icon.className = `icon ${item.dataset.tone}`;
  icon.append(item.querySelector("svg").cloneNode(true));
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
  const words = input.value.trim().toLowerCase().split(WHITESPACE);
  if (words[0] === "") {
    results.hidden = true;
    status.textContent = "";
    return;
  }
  const found = [...document.querySelectorAll("[data-search]")].filter((item) =>
    words.every((word) => item.dataset.search.includes(word))
  );
  results.replaceChildren(...found.slice(0, MAX_RESULTS).map(resultLink));
  if (found.length === 0) {
    const none = document.createElement("p");
    none.textContent = "No app matches that. Try “weather” or “tickets”.";
    results.append(none);
  }
  results.hidden = false;
  status.textContent =
    found.length === 1 ? "1 app matches" : `${found.length} apps match`;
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
  const toggle = panel.querySelector("[data-soon-toggle]");
  const entries = [...panel.querySelectorAll("[data-soon-id]")];
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  let circles = [];
  let width = 0;
  let height = 0;
  let frame = 0;
  let drag = null;
  // A drag ends with a click on the same button; that click chooses nothing.
  let dragged = false;

  const buttons = entries.map((entry) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "circle";
    const name = document.createElement("span");
    name.textContent = entry.dataset.name;
    button.append(entry.querySelector("svg").cloneNode(true), name);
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
      frames = drag ? 0 : frames + 1;
      const done = !drag && (still > 8 || frames > MAX_FRAMES);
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
    button.addEventListener("click", () => {
      if (dragged) dragged = false;
      else chooseSoon(entries[index].dataset.soonId);
    });
    button.addEventListener("pointerdown", (event) => {
      dragged = false;
      drag = {
        circle: circles[index],
        id: event.pointerId,
        fromX: circles[index].x - event.clientX,
        fromY: circles[index].y - event.clientY,
        startX: event.clientX,
        startY: event.clientY,
      };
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
    if (drag?.id !== event.pointerId) return;
    const { circle } = drag;
    const far = Math.hypot(
      event.clientX - drag.startX,
      event.clientY - drag.startY
    );
    // A tap that slips a little is still a tap.
    if (!circle.held && far < 7) return;
    circle.held = true;
    dragged = true;
    const x = event.clientX + drag.fromX;
    const y = event.clientY + drag.fromY;
    circle.vx = (x - circle.x) * 0.6;
    circle.vy = (y - circle.y) * 0.6;
    circle.x = x;
    circle.y = y;
    move();
  });
  const release = (event) => {
    if (drag?.id !== event.pointerId) return;
    const wasHeld = drag.circle.held;
    drag.circle.held = false;
    drag = null;
    if (wasHeld) move();
  };
  window.addEventListener("pointerup", release);
  window.addEventListener("pointercancel", release);

  const show = (asCircles) => {
    panel.classList.toggle("has-circles", asCircles);
    pool.hidden = !asCircles;
    toggle.textContent = asCircles ? "Show as a list" : "Show as circles";
    if (asCircles) place();
  };
  toggle.addEventListener("click", () => show(pool.hidden));
  toggle.hidden = false;
  chooseSoon(entries[0].dataset.soonId);
  show(true);
  new ResizeObserver(place).observe(pool);
}

if (panel) setupCircles();
