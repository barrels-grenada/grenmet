import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { WriterField, WriterProvider } from "@/components/writer";

afterEach(cleanup);

function page(id: string) {
  return (
    <WriterProvider id={id}>
      <form>
        <WriterField />
        <textarea aria-label="Remark" />
      </form>
    </WriterProvider>
  );
}

function drawAndType() {
  const { rerender } = render(page("user-a"));
  fireEvent.change(screen.getByLabelText("Remark"), {
    target: { value: "Words of user A" },
  });
  return rerender;
}

const remark = () => screen.getByLabelText<HTMLTextAreaElement>("Remark").value;
const writer = () =>
  document.querySelector<HTMLInputElement>('input[name="writer"]')?.value;

describe("WriterProvider", () => {
  it("starts a form again when the page is for another account", () => {
    const rerender = drawAndType();
    rerender(page("user-b"));
    expect(writer()).toBe("user-b");
    expect(remark()).toBe("");
  });

  it("keeps what was typed when the same person's page is refreshed", () => {
    const rerender = drawAndType();
    rerender(page("user-a"));
    expect(writer()).toBe("user-a");
    expect(remark()).toBe("Words of user A");
  });
});
