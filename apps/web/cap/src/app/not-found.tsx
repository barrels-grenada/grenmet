import { NotFoundMessage } from "@/components/not-found-message";
import PublicLayout from "./(public)/layout";

/** Unmatched addresses render outside any group, so this adds the public chrome. */
export default function NotFound() {
  return (
    <PublicLayout>
      <NotFoundMessage />
    </PublicLayout>
  );
}
