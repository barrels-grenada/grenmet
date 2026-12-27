import Link from "next/link";
import { LearnShell } from "@/components/learn-shell";

export default function NotFound() {
  return (
    <LearnShell>
      <h1 className="text-3xl font-extrabold tracking-tight">
        That page is not here
      </h1>
      <p className="mt-3">
        <Link className="underline underline-offset-4" href="/">
          See all courses
        </Link>
      </p>
    </LearnShell>
  );
}
