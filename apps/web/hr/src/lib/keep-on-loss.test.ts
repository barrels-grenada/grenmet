import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import { redirect } from "next/navigation";
import { expect, it } from "vitest";
import { keepOnLoss } from "@/lib/keep-on-loss";
import { NO_ANSWER, OLDER_PAGE, STILL_SIGNED_IN } from "@/lib/loss-words";

interface State {
  message: string;
  status: "idle" | "done" | "error";
}
const IDLE: State = { message: "", status: "idle" };

function typed() {
  const data = new FormData();
  data.set("notes", "Called at six");
  data.set("request_id", "first");
  data.set("sign_consent", "on");
  return data;
}

it("keeps what was typed and the id, never the signing", async () => {
  const send = keepOnLoss<State>(() => Promise.reject(new TypeError("lost")));
  expect(await send(IDLE, typed())).toEqual({
    message: `${NO_ANSWER} ${STILL_SIGNED_IN}`,
    sent: { notes: "Called at six", request_id: "first" },
    status: "error",
  });
});

it("says that nothing was sent from a page of before an update", async () => {
  const send = keepOnLoss<State>(() =>
    Promise.reject(new UnrecognizedActionError("gone"))
  );
  expect((await send(IDLE, typed())).message).toBe(OLDER_PAGE);
});

it("lets a redirect through", async () => {
  const send = keepOnLoss<State>(async () => redirect("/signin"));
  await expect(send(IDLE, typed())).rejects.toThrow("NEXT_REDIRECT");
});
