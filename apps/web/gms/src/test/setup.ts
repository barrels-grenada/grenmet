import "@testing-library/jest-dom/vitest";

import { afterEach, vi } from "vitest";
import { sharedAnswers } from "@/lib/shared-answers";

// Keep telemetry outside component tests and avoid loading its Node bundler hooks.
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

// jsdom has no layout, so nothing ever changes size.
class StillObserver implements ResizeObserver {
  disconnect = vi.fn();
  observe = vi.fn();
  unobserve = vi.fn();
}
globalThis.ResizeObserver ??= StillObserver;

// Answers that visitors share must not pass from one test to the next.
afterEach(() => sharedAnswers.clear());
