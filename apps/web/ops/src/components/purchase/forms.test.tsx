import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WriterProvider } from "@/components/writer";
import { dropAllWords } from "@/lib/kept-words";
import { UNKNOWN_ORDER, UNKNOWN_POLICY } from "@/lib/purchase/pages";
import { PurchaseActionForm, Reason } from "./action-form";

const goTo = vi.hoisted(() => vi.fn());
vi.mock("@/lib/next-page", async (original) => ({
  ...(await original<typeof import("@/lib/next-page")>()),
  goTo,
}));
vi.mock("@/components/users/code-form", () => ({
  CodeForm: ({ onVerified }: { onVerified: () => void }) => (
    <button onClick={onVerified} type="button">
      Finish fictional check
    </button>
  ),
}));

const writer = "10000000-0000-4000-8000-000000000010";
const request = "10000000-0000-4000-8000-000000000011";
const base = "/fictional/purchase-orders";
function form(policy = false, account = writer) {
  return (
    <WriterProvider id={account}>
      <PurchaseActionForm
        action={`/api/org${base}/save`}
        back={base}
        label="Send"
        once={policy ? undefined : request}
        policy={policy}
      >
        <Reason />
        <input name="version" type="hidden" value="17" />
        <input name="round" type="hidden" value="3" />
        <input name="step" type="hidden" value="4" />
      </PurchaseActionForm>
    </WriterProvider>
  );
}
const response = (status: number, kind: string, fields: object = {}) =>
  new Response(JSON.stringify({ kind, ...fields }), { status });
const send = () =>
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
const reason = () => screen.getByLabelText("Reason");

afterEach(() => {
  cleanup();
  dropAllWords();
  vi.unstubAllGlobals();
  goTo.mockClear();
});

it("repeats the exact displayed decision after a fresh check", async () => {
  const post = vi
    .fn()
    .mockResolvedValueOnce(
      response(403, "forbidden", { code: "step_up_required" })
    )
    .mockResolvedValueOnce(response(201, "ok", { to: base }));
  vi.stubGlobal("fetch", post);
  render(form());
  fireEvent.input(reason(), { target: { value: "Fictional reason" } });
  send();
  const checked = await screen.findByRole("button", {
    name: "Finish fictional check",
  });
  expect(post).toHaveBeenCalledTimes(1);
  fireEvent.click(checked);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  const first = JSON.parse(post.mock.calls[0]?.[1].body);
  expect(first).toMatchObject({
    writer,
    request,
    version: "17",
    round: "3",
    step: "4",
    reason: "Fictional reason",
  });
  expect(JSON.parse(post.mock.calls[1]?.[1].body)).toEqual(first);
});

it("keeps a lost decision unknown, with the text and key retained", async () => {
  const post = vi
    .fn()
    .mockRejectedValue(new Error("Fictional dropped connection"));
  vi.stubGlobal("fetch", post);
  render(form());
  fireEvent.input(reason(), { target: { value: "Fictional reason" } });
  send();
  expect(await screen.findByRole("alert")).toHaveTextContent(UNKNOWN_ORDER);
  expect(screen.getByRole("link")).toHaveAttribute("target", "_blank");
  expect(reason()).toHaveValue("Fictional reason");
  expect(goTo).not.toHaveBeenCalled();
  send();
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  expect(post.mock.calls[0]?.[1].body).toBe(post.mock.calls[1]?.[1].body);
});

it("keeps an unanswered policy change visible and requires another read", async () => {
  const post = vi
    .fn()
    .mockResolvedValue(response(502, "unsure", { message: UNKNOWN_POLICY }));
  vi.stubGlobal("fetch", post);
  render(form(true));
  fireEvent.input(reason(), { target: { value: "Fictional value" } });
  send();
  expect(await screen.findByRole("alert")).toHaveTextContent(UNKNOWN_POLICY);
  expect(reason()).toHaveValue("Fictional value");
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  send();
  expect(post).toHaveBeenCalledTimes(1);
  expect(goTo).not.toHaveBeenCalled();
});

it("does not restore the first account's text after an account change", () => {
  const view = render(form());
  fireEvent.input(reason(), { target: { value: "Fictional private text" } });
  view.rerender(form(false, "10000000-0000-4000-8000-000000000020"));
  expect(reason()).toHaveValue("");
});
