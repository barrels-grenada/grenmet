// The shared header's app grid is a native <details>, so it opens and closes
// with no script. This adds what a details lacks: Escape, a click outside and
// focus moving out of the panel close it, and Escape returns focus to the
// button. Progressive enhancement.
for (const grid of document.querySelectorAll(".shared-header-grid")) {
  document.addEventListener("click", (event) => {
    if (grid.open && !grid.contains(event.target)) {
      grid.open = false;
    }
  });
  grid.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && grid.open) {
      grid.open = false;
      grid.querySelector("summary")?.focus();
    }
  });
  // Tabbing past the last link: focus lands outside the grid, so close it.
  // A null relatedTarget (window blur, a click on blank page) is left to the
  // outside-click handler.
  grid.addEventListener("focusout", (event) => {
    const next = event.relatedTarget;
    if (grid.open && next instanceof Node && !grid.contains(next)) {
      grid.open = false;
    }
  });
}
