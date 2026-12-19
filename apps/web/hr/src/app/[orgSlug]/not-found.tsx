import { NotFoundContent } from "@/components/not-found-content";

// Inside `[orgSlug]/layout.tsx`: the shell (or its plain frame) owns `main`.
export default function OrganisationNotFound() {
  return <NotFoundContent />;
}
