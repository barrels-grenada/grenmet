import { expect, it } from "vitest";
import robots from "@/app/robots";
import { env } from "@/lib/env";

it("allows public pages, excludes email status links and names the sitemap", () => {
  const rules = robots();
  expect(rules.rules).toEqual({
    userAgent: "*",
    allow: "/",
    disallow: ["/subscribe/status"],
  });
  expect(rules.sitemap).toBe(
    new URL("/sitemap.xml", env.NEXT_PUBLIC_SITE_URL).toString()
  );
});
