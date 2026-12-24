import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { requestId } from "@/lib/sent-fields";
import { RequestIdField } from "./request-id-field";

const FIRST = "11111111-1111-4111-8111-111111111111";
const NEXT = "22222222-2222-4222-8222-222222222222";

function field(id: string, sent?: string) {
  return (
    <form data-testid="form">
      <RequestIdField requestId={id} sent={sent} />
    </form>
  );
}

it("keeps the id of the opened form when the page is drawn again", () => {
  const { getByTestId, rerender } = render(field(FIRST));
  rerender(field(NEXT));
  const data = new FormData(getByTestId("form") as HTMLFormElement);
  expect(requestId(data)).toBe(FIRST);
});

it("starts from the id that was sent, as with scripts off", () => {
  const { getByTestId } = render(field(NEXT, FIRST));
  const data = new FormData(getByTestId("form") as HTMLFormElement);
  expect(requestId(data)).toBe(FIRST);
});

it("ignores an id that is not one of ours", () => {
  const data = new FormData();
  expect(requestId(data)).toBeUndefined();
  data.set("request_id", "nope");
  expect(requestId(data)).toBeUndefined();
});
