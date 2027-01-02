import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WriterProvider } from "@/components/writer";
import { PAGE_ACCOUNT_HEADER } from "@/lib/page-account";
import { PurchaseActionForm } from "./action-form";
import { PurchaseClient } from "./purchase-client";

const account = "10000000-0000-4000-8000-000000000010";
const order = "/fictional/purchase-orders/10000000-0000-4000-8000-000000000020";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("sends the code of the two-step prompt through this app, for who opened the page", async () => {
  const fetcher = vi.fn<typeof fetch>(async (target) =>
    String(target instanceof Request ? target.url : target).includes("step-up")
      ? Response.json({
          expires_at: "2027-01-02T00:10:00Z",
          step_up_verified_at: "2027-01-02T00:00:00Z",
        })
      : Response.json(
          { code: "step_up_required", kind: "forbidden" },
          { status: 403 }
        )
  );
  vi.stubGlobal("fetch", fetcher);
  // Node's Request takes no relative address; a browser reads it from the page.
  const NodeRequest = Request;
  vi.stubGlobal(
    "Request",
    class extends NodeRequest {
      constructor(target: string, init?: RequestInit) {
        super(new URL(target, window.location.href), init);
      }
    }
  );
  render(
    <WriterProvider id={account}>
      <PurchaseClient>
        <PurchaseActionForm
          action={`/api/org${order}/approve`}
          back={order}
          label="Approve"
          once="10000000-0000-4000-8000-000000000030"
        >
          <input name="version" type="hidden" value="1" />
        </PurchaseActionForm>
      </PurchaseClient>
    </WriterProvider>
  );
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  fireEvent.change(await screen.findByLabelText("Authenticator code"), {
    target: { value: "000000" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));

  const sent = fetcher.mock.calls[1]?.[0];
  if (!(sent instanceof NodeRequest)) throw new Error("No code was sent");
  expect(sent.url).toBe(
    `${window.location.origin}/api/v1/auth/sessions/me/step-up`
  );
  expect(sent.headers.get(PAGE_ACCOUNT_HEADER)).toBe(account);
});
