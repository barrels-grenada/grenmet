import { readHeaderPerson, signOutPage, wasSignedIn } from "./header-person.js";

// The shared header's panels (the app grid and the account menu) are native
// <details>, so they open and close with no script. This adds what a details
// lacks: Escape, a click outside and focus moving out of the panel close it, and
// Escape returns focus to the button. Progressive enhancement.
function closesByItself(panel) {
  document.addEventListener("click", (event) => {
    if (panel.open && !panel.contains(event.target)) {
      panel.open = false;
    }
  });
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && panel.open) {
      panel.open = false;
      panel.querySelector("summary")?.focus();
    }
  });
  // Tabbing past the last link: focus lands outside the panel, so close it.
  // A null relatedTarget (window blur, a click on blank page) is left to the
  // outside-click handler.
  panel.addEventListener("focusout", (event) => {
    const next = event.relatedTarget;
    if (panel.open && next instanceof Node && !panel.contains(next)) {
      panel.open = false;
    }
  });
}

const grid = document.querySelector(".shared-header-grid");
if (grid) {
  closesByItself(grid);
  // Browsers keep the scroll of a closed list; it always opens at the top.
  grid.addEventListener("toggle", () => {
    const list = grid.querySelector(".shared-header-grid-list");
    if (list) {
      list.scrollTop = 0;
    }
  });
}
// A button elsewhere on the page can open the app grid: <button data-open-apps>.
for (const opener of document.querySelectorAll("[data-open-apps]")) {
  opener.addEventListener("click", (event) => {
    if (!grid) {
      return;
    }
    // Not the outside click that closes the grid.
    event.stopPropagation();
    grid.open = true;
    grid.scrollIntoView({ block: "nearest" });
    grid.querySelector("summary")?.focus();
  });
}

const SVG = "http://www.w3.org/2000/svg";

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) {
    node.textContent = text;
  }
  return node;
}

function link(href, text, className = "") {
  const node = element("a", className, text);
  node.href = href;
  return node;
}

/** A plain head and shoulders, for an account without a name. */
function personIcon() {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "shared-header-nobody");
  const shape = document.createElementNS(SVG, "path");
  shape.setAttribute(
    "d",
    "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0"
  );
  svg.append(shape);
  return svg;
}

/** The round button and its menu, with the same words as the apps' AccountMenu. */
function accountMenu(person, { account, auth }) {
  const menu = element("details", "shared-header-account");
  const button = element("summary", "");
  button.setAttribute("aria-label", `Account menu for ${person.name}`);
  const face = element("span", "shared-header-face", person.initials);
  if (!person.initials) {
    face.append(personIcon());
  }
  if (person.photoUrl) {
    const photo = element("img", "shared-header-photo");
    photo.alt = "";
    // The initials or the icon stay underneath until the photo is there, and if it fails.
    photo.addEventListener("load", () => face.replaceChildren(photo));
    photo.src = person.photoUrl;
  }
  button.append(face);
  const panel = element("div", "shared-header-menu");
  panel.append(
    element("p", "shared-header-person", person.name),
    link(account, "Manage your Barrels account", "shared-header-manage"),
    link(signOutPage(auth, location.href), "Sign out")
  );
  menu.append(button, panel);
  closesByItself(menu);
  return menu;
}

// Built signed out. The sign-in site says who is here; until then, or when it
// does not answer, Sign in stays.
const signIn = document.querySelector(".shared-header-signin");
if (signIn?.dataset.account) {
  const address = new URL(signIn.href);
  const { account } = signIn.dataset;
  // Back to the page the visitor was on, not always the homepage.
  address.searchParams.set("returnTo", location.origin + location.pathname);
  signIn.href = address.href;

  let shown = signIn;
  const show = (next) => {
    shown.replaceWith(next);
    shown = next;
  };
  const ask = async () => {
    const person = await readHeaderPerson(address.origin);
    show(
      person ? accountMenu(person, { account, auth: address.origin }) : signIn
    );
  };
  if (wasSignedIn()) {
    show(element("span", "shared-header-face shared-header-waiting"));
  }
  ask();
  // The Back button can restore a page from before a sign-out.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      ask();
    }
  });
}
