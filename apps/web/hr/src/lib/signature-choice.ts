import type { SignatureChoice } from "@/components/leave-request-form";
import type { SignatureLoad } from "@/lib/hr-my-signature";

/** The saved signature as a form shows it. */
export function signatureChoice(load: SignatureLoad): SignatureChoice {
  if (!load.ok) {
    return { state: "unavailable" };
  }
  return load.signature
    ? {
        imageDataUrl: load.signature.image_data_url,
        state: "saved",
        version: load.signature.version,
      }
    : { state: "missing" };
}
