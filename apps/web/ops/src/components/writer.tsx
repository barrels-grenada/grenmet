"use client";

import type { ReactNode } from "react";
import { createContext, useContext } from "react";

const Writer = createContext<string | undefined>(undefined);

/** Says who opened the page, for every form on it. */
export function WriterProvider({
  children,
  id,
}: Readonly<{ children: ReactNode; id: string }>) {
  return <Writer value={id}>{children}</Writer>;
}

export function useWriter(): string | undefined {
  return useContext(Writer);
}

/**
 * The person who opened the form. On a shared computer somebody else can sign
 * in meanwhile; `handleAction` then refuses, so nothing is saved in their name.
 */
export function WriterField() {
  const id = useWriter();
  return id ? <input name="writer" type="hidden" value={id} /> : null;
}
