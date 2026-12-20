import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const path = vi.hoisted(() => ({ current: "/gaa/x" }));
vi.mock("next/navigation", () => ({ usePathname: () => path.current }));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

import RouteError from "./error";
import NotFound from "./not-found";

const SKIP = /skip to/iu;
const failure = Object.assign(new Error("boom"), { digest: "abc" });

describe("root 404 and error pages", () => {
  for (const [label, show] of [
    ["not-found", () => <NotFound />],
    ["error", () => <RouteError error={failure} retry={() => undefined} />],
  ] as const) {
    it(`${label} under an organisation path has one skip link and one main#main-content`, () => {
      path.current = "/gaa/x";
      const { container } = render(show());
      expect(screen.getAllByRole("link", { name: SKIP })).toHaveLength(1);
      expect(screen.getAllByRole("main")).toHaveLength(1);
      expect(container.querySelectorAll("#main-content")).toHaveLength(1);
    });

    it(`${label} elsewhere leaves the skip link to the root layout but keeps the landmark`, () => {
      path.current = "/signin";
      const { container } = render(show());
      expect(screen.queryAllByRole("link", { name: SKIP })).toHaveLength(0);
      expect(container.querySelectorAll("main#main-content")).toHaveLength(1);
    });
  }
});
