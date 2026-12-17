import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll } from "vitest";
import { server } from "./msw-server";

// jsdom has no layout; input-otp uses this hit-test API from a timer after
// focus. A null result represents an empty layout in these component tests.
if (typeof document !== "undefined" && !("elementFromPoint" in document)) {
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => null,
  });
}

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
