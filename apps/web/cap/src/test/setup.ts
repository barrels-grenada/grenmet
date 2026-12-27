import "@testing-library/jest-dom/vitest";
import { vi } from "vitest";

// Outside a request there are no cookies to read; a test that needs some mocks its own.
vi.mock("next/headers", async (original) => ({
  ...(await original<typeof import("next/headers")>()),
  cookies: async () => new Map(),
}));
