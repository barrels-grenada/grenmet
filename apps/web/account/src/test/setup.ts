import "@testing-library/jest-dom/vitest";

// jsdom has no layout; input-otp uses this hit-test API from a timer after
// focus. A null result represents an empty layout in these component tests.
if (typeof document !== "undefined" && !("elementFromPoint" in document)) {
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => null,
  });
}
