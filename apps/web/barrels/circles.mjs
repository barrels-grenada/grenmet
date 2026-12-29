// The coming-soon circles of the home page: pure positions, no DOM, so
// node:test checks them directly. Each circle is { x, y, vx, vy, r, target,
// held, over }. `held` is under a finger or the mouse and is moved by it, never
// by the others. `over` is a mouse resting on it.
const GAP = 7;
const EDGE = 2;
const PULL = 0.006;
const DRAG = 0.86;
const GROW = 1.07;
const PASSES = 5;
// More than this and circles can jam against each other after a drag.
const FILL = 0.52;

// Radii that fill about half of the space, in the proportions of `weights`.
function radiiFor(weights, width, height) {
  const area = weights.reduce((sum, weight) => sum + weight ** 2, 0);
  const base = Math.min(
    Math.sqrt((width * height * FILL) / Math.PI / area),
    height * 0.22
  );
  return weights.map((weight) => base * weight);
}

// Circles in rows of three across the space, before they settle.
function startCircles(radii, width, height) {
  const rows = Math.ceil(radii.length / 3);
  return radii.map((radius, index) => ({
    x: width * (0.18 + 0.32 * (index % 3)),
    // Not exactly in line: neighbours in a row could never slide past.
    y: (height * (Math.floor(index / 3) + 0.45 + 0.1 * (index % 2))) / rows,
    vx: 0,
    vy: 0,
    r: radius,
    target: radius,
    held: false,
    over: false,
  }));
}

function pushApart(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const distance = Math.hypot(dx, dy) || 0.01;
  const overlap = a.r + b.r + GAP - distance;
  if (overlap <= 0) return;
  // The smaller circle gives way more; a held one does not move at all.
  let share = b.r / (a.r + b.r);
  if (a.held) share = 0;
  if (b.held) share = 1;
  a.x -= (dx / distance) * overlap * share;
  a.y -= (dy / distance) * overlap * share;
  b.x += (dx / distance) * overlap * (1 - share);
  b.y += (dy / distance) * overlap * (1 - share);
}

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/** Moves every circle one step. Returns how far they moved in all. */
export function step(circles, width, height) {
  const before = circles.map(({ x, y, r }) => ({ x, y, r }));
  for (const circle of circles) {
    circle.r += (circle.target * (circle.over ? GROW : 1) - circle.r) * 0.16;
    if (circle.held) continue;
    circle.vx =
      (circle.vx +
        (width / 2 - circle.x) * PULL * Math.min(1, height / width)) *
      DRAG;
    circle.vy = (circle.vy + (height / 2 - circle.y) * PULL) * DRAG;
    circle.x += circle.vx;
    circle.y += circle.vy;
  }
  for (let pass = 0; pass < PASSES; pass++) {
    for (const [index, circle] of circles.entries())
      for (const other of circles.slice(index + 1)) pushApart(circle, other);
    for (const circle of circles) {
      const room = circle.r + EDGE;
      circle.x = clamp(circle.x, room, width - room);
      circle.y = clamp(circle.y, room, height - room);
    }
  }
  return circles.reduce(
    (sum, { x, y, r }, index) =>
      sum +
      Math.hypot(x - before[index].x, y - before[index].y) +
      Math.abs(r - before[index].r),
    0
  );
}

/** Runs the circles to their resting place at once. */
export function settle(circles, width, height, steps = 400) {
  for (let count = 0; count < steps; count++) step(circles, width, height);
  return circles;
}

/** Whether no two circles touch (within a pixel, for rounding). */
export const isApart = (circles) =>
  circles.every((a, index) =>
    circles
      .slice(index + 1)
      .every((b) => Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r - 1)
  );

/** Circles at rest, apart and inside: as large as fits the space. */
export function packCircles(weights, width, height) {
  let radii = radiiFor(weights, width, height);
  let circles = [];
  for (let attempt = 0; attempt < 12; attempt++) {
    circles = settle(startCircles(radii, width, height), width, height);
    if (isApart(circles)) break;
    radii = radii.map((radius) => radius * 0.93);
  }
  return circles;
}

/**
 * One circle in the hand at a time. `move` and `release` say whether the circles
 * need drawing. A circle is let go even when the page never hears the release,
 * as when a menu opens or the pointer leaves the window.
 */
export function createDrag() {
  let drag = null;
  let dragged = false;
  const release = (event) => {
    if (drag?.id !== event.pointerId) return false;
    const { circle } = drag;
    const wasHeld = circle.held;
    circle.held = false;
    drag = null;
    return wasHeld;
  };
  return {
    active: () => drag !== null,
    release,
    start(circle, event) {
      if (event.button !== 0) return false;
      // A new press ends an older one, so no circle stays in the hand.
      if (drag) drag.circle.held = false;
      dragged = false;
      drag = {
        circle,
        id: event.pointerId,
        fromX: circle.x - event.clientX,
        fromY: circle.y - event.clientY,
        startX: event.clientX,
        startY: event.clientY,
      };
      return true;
    },
    move(event) {
      if (drag?.id !== event.pointerId) return false;
      // The button is up already: the page missed the release.
      if (event.buttons === 0) return release(event);
      const { circle } = drag;
      const far = Math.hypot(
        event.clientX - drag.startX,
        event.clientY - drag.startY
      );
      // A tap that slips a little is still a tap.
      if (!circle.held && far < 7) return false;
      circle.held = true;
      dragged = true;
      const x = event.clientX + drag.fromX;
      const y = event.clientY + drag.fromY;
      circle.vx = (x - circle.x) * 0.6;
      circle.vy = (y - circle.y) * 0.6;
      circle.x = x;
      circle.y = y;
      return true;
    },
    /** Whether this click only ends a drag. A click from the keyboard never does. */
    endedBy(click) {
      const ends = dragged && click.detail > 0;
      dragged = false;
      return ends;
    },
  };
}
