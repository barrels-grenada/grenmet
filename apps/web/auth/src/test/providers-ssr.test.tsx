import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Providers } from "@/app/providers";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

it("includes the sign-in form in server HTML before analytics initializes", () => {
  const html = renderToString(
    <Providers>
      <form>
        <input name="email" />
        <button type="submit">Sign in</button>
      </form>
    </Providers>
  );
  expect(html).toContain("<form");
  expect(html).toContain('name="email"');
  expect(html).toContain("Sign in");
});

const THEME_SCRIPT_NONCE = /<script[^>]*nonce="bm9uY2UtMDE="/u;

// #2348: the auth app's CSP has no 'unsafe-inline' for scripts, so next-themes'
// inline theme script runs only with this request's nonce.
it("puts the request nonce on the inline theme script", () => {
  const html = renderToString(
    <Providers nonce="bm9uY2UtMDE=">
      <p>page</p>
    </Providers>
  );
  expect(html).toMatch(THEME_SCRIPT_NONCE);
});

it("renders the theme script without a nonce when none is set (development)", () => {
  const html = renderToString(
    <Providers>
      <p>page</p>
    </Providers>
  );
  expect(html).toContain("<script");
  expect(html).not.toContain("nonce=");
});
