import { cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { WriterProvider } from "@/components/writer";
import { PolicyEditor } from "./policy-editor";

const editor = (
  <WriterProvider id="10000000-0000-4000-8000-000000000010">
    <PolicyEditor
      currency="XCD"
      path="/fictional/purchase-orders/settings"
      people={[]}
      policy={null}
    />
  </WriterProvider>
);

afterEach(cleanup);

it("takes no typing before the page works, because that would not be saved", () => {
  const container = document.createElement("div");
  container.innerHTML = renderToString(editor);
  document.body.append(container);
  expect(screen.getByLabelText("Level name")).toBeDisabled();

  render(editor, { container, hydrate: true });
  expect(screen.getByLabelText("Level name")).toBeEnabled();
});
