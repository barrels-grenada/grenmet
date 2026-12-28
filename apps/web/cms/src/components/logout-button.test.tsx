import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LogoutButton } from "./logout-button";

describe("LogoutButton", () => {
  it("names the signed-in person on the all-apps form only", () => {
    const html = renderToStaticMarkup(
      <LogoutButton user={{ fastapiUserId: "ann" }} />
    );
    const [thisApp, allApps] = html.split("</form>");
    expect(thisApp).not.toContain('name="account"');
    expect(allApps).toContain('action="/auth/logout-all"');
    expect(allApps).toContain('name="account" value="ann"');
  });

  it("names nobody when the person is not known", () => {
    expect(renderToStaticMarkup(<LogoutButton user={null} />)).toContain(
      'name="account" value=""'
    );
  });
});
