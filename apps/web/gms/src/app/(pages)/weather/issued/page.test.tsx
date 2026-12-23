import { expect, it } from "vitest";
import {
  PublishedProducts,
  WARNINGS_ELSEWHERE,
} from "@/components/pages/published-products";
import ForecastProductsPage from "./page";

it("leads from its empty kinds to the warnings, which are not in this list", () => {
  const parts: { props: Record<string, unknown>; type: unknown }[] =
    ForecastProductsPage().props.children;
  const list = parts.find((part) => part.type === PublishedProducts);
  expect(list?.props.emptyHeading).toBe("No current issue");
  expect(list?.props.emptyNote).toBe(WARNINGS_ELSEWHERE);
});
