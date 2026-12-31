import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LogoutButton } from "./logout-button";

describe("LogoutButton", () => {
  it("names the signed-in person on both forms", () => {
    const html = renderToStaticMarkup(
      <LogoutButton user={{ fastapiUserId: "ann" }} />
    );
    const [thisDevice, everywhere] = html.split("</form>");
    expect(thisDevice).toContain('action="/auth/logout"');
    expect(thisDevice).toContain('name="account" value="ann"');
    expect(everywhere).toContain('action="/auth/logout-all"');
    expect(everywhere).toContain('name="account" value="ann"');
  });

  it("names nobody when the person is not known", () => {
    expect(renderToStaticMarkup(<LogoutButton user={null} />)).toContain(
      'name="account" value=""'
    );
  });
});
