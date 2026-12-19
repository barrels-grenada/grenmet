import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";

/**
 * A page outside the admin shell (sign-in, 404, error, refusal): it draws its
 * own skip link and main landmark, because the shell's are not there.
 */
export function PlainPage({
  children,
  className,
}: Readonly<{ children: React.ReactNode; className?: string }>) {
  return (
    <>
      <SkipLink />
      <main
        className={className ?? "outline-none"}
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
      >
        {children}
      </main>
    </>
  );
}
