"use client";

import type { ReactNode } from "react";
import { createContext, useContext, useEffect } from "react";
import { dropAllWords, keepFor } from "@/lib/kept-words";

const Writer = createContext<string | undefined>(undefined);

/**
 * Tells what is kept on this page who it is for now, also on a page without a form:
 * the words of the person before are gone by the time somebody goes back.
 */
export function KeptWordsFor({ account }: Readonly<{ account: string }>) {
  useEffect(() => {
    keepFor(account);
    const signOut = (event: SubmitEvent) => {
      if (
        event.target instanceof HTMLFormElement &&
        event.target.getAttribute("action") === "/auth/logout"
      )
        dropAllWords();
    };
    document.addEventListener("submit", signOut, true);
    return () => document.removeEventListener("submit", signOut, true);
  }, [account]);
  return null;
}

/**
 * Says who opened the page, for every form on it; the wall screen has none.
 * The key starts the forms again when the page is for another account.
 */
export function WriterProvider({
  children,
  id,
}: Readonly<{ children: ReactNode; id: string | undefined }>) {
  return (
    <Writer key={id} value={id}>
      {id ? <KeptWordsFor account={id} /> : null}
      {children}
    </Writer>
  );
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
