import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  deleteSignatureAction,
  saveSignatureAction,
} from "@/app/[orgSlug]/me/signature/actions";
import {
  DeleteSignatureForm,
  SaveSignatureForm,
} from "@/components/signature-forms";

vi.mock("@/app/[orgSlug]/me/signature/actions", () => ({
  deleteSignatureAction: vi.fn(),
  saveSignatureAction: vi.fn(),
}));

const SAVED = "Signature saved.";
const DELETED = "Saved signature deleted.";
const FILE = /Picture of your signature/u;

it("takes back its answer once the signature is deleted", async () => {
  vi.mocked(saveSignatureAction).mockResolvedValue({
    message: SAVED,
    status: "done",
  });
  const page = render(<SaveSignatureForm orgSlug="gaa" version={null} />);
  fireEvent.click(screen.getByRole("button", { name: "Save signature" }));
  expect(await screen.findByText(SAVED)).toBeVisible();
  page.rerender(<SaveSignatureForm deleted orgSlug="gaa" version={null} />);
  expect(screen.queryByText(SAVED)).toBeNull();
});

it("says that it was deleted after the form itself is gone", async () => {
  vi.mocked(deleteSignatureAction).mockResolvedValue({
    message: DELETED,
    status: "done",
  });
  const page = render(<DeleteSignatureForm orgSlug="gaa" version="v1" />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Delete saved signature" })
  );
  await vi.waitFor(() => expect(deleteSignatureAction).toHaveBeenCalled());
  page.rerender(<DeleteSignatureForm orgSlug="gaa" version={null} />);
  expect(await screen.findByText(DELETED)).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});

it("refuses a picture that is not a small PNG before it is sent", () => {
  render(<SaveSignatureForm orgSlug="gaa" version={null} />);
  const jpeg = new File(["x"], "me.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText(FILE), { target: { files: [jpeg] } });
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Choose a PNG picture under 250 KB."
  );
});
