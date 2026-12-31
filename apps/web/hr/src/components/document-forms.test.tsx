import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { uploadDocumentAction } from "@/app/[orgSlug]/me/documents/actions";
import { UploadDocumentForm } from "@/components/document-forms";
import { UPLOAD_FILE_LIMIT_BYTES } from "@/lib/body-limit";

vi.mock("@/app/[orgSlug]/me/documents/actions", () => ({
  archiveDocumentAction: vi.fn(),
  updateDocumentAction: vi.fn(),
  uploadDocumentAction: vi.fn(async () => ({ message: "No", status: "error" })),
}));

const FILE_LABEL = /^File/u;

function choose(size: number) {
  const file = new File(["a"], "a.pdf", { type: "application/pdf" });
  Object.defineProperty(file, "size", { value: size });
  fireEvent.change(screen.getByLabelText(FILE_LABEL), {
    target: { files: [file] },
  });
  fireEvent.submit(screen.getByRole("form"));
}

it("does not send a file that is too large", async () => {
  render(<UploadDocumentForm orgSlug="gaa" userId={null} />);
  choose(UPLOAD_FILE_LIMIT_BYTES + 1);
  expect(screen.getByRole("alert")).toHaveTextContent("larger than 8 MB");
  expect(uploadDocumentAction).not.toHaveBeenCalled();
  choose(UPLOAD_FILE_LIMIT_BYTES);
  expect(await screen.findByText("No")).toBeInTheDocument();
  expect(uploadDocumentAction).toHaveBeenCalledTimes(1);
});
