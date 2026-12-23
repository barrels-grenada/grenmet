"use client";

import { eregisterPublicCurrentConditions } from "@barrelsgd/api-client";
import { REGISTER_HINT, registerFill } from "@/lib/wxproducts/register-fill";
import type { FillProps } from "./dated-fill-button";
import { DatedFillButton } from "./dated-fill-button";

/** Only the accepted MBIA observation at noon on the issue date qualifies. */
export function RegisterFillButton(props: FillProps) {
  async function read(date: string, signal: AbortSignal) {
    const current = await eregisterPublicCurrentConditions({ signal }).unwrap();
    return registerFill({
      date,
      fields: props.fields,
      observation: current.observation,
    });
  }
  return (
    <DatedFillButton
      {...props}
      hint={REGISTER_HINT}
      prefix=""
      read={read}
      source="register"
      values={{}}
    />
  );
}
