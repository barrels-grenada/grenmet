// The shared header's app grid is a native <details>, so it opens and closes
// with no script. This adds what a details lacks: Escape and a click outside
// close it, and Escape returns focus to the button. Progressive enhancement.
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
}
