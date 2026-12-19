import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

/**
 * Any address under an organisation that no page owns (`/gaa/x`). It answers
 * 404 inside `[orgSlug]/layout.tsx`, so the page keeps the shell, its skip link
 * and its `main`, instead of falling to the bare root not-found page.
 */
export default function UnknownOrganisationPath() {
  notFound();
}
