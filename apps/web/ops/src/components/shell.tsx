import { Logo } from "@barrelsgd/gms/components/logo";
import { MAIN_CONTENT_ID } from "@barrelsgd/ui/components/ui/skip-link";
import Link from "next/link";

export function Shell({
  children,
  email,
  title,
}: Readonly<{ children: React.ReactNode; email: string; title: string }>) {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="bg-card border-b">
        <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-3">
          <Link className="flex items-center gap-3 leading-tight" href="/">
            <Logo alt="" className="h-8 w-auto" variant="monogram" />
            <span className="font-semibold">Ops</span>
          </Link>
          <span className="text-muted-foreground text-sm">{title}</span>
          <div className="ml-auto flex items-center gap-3 text-sm">
            <span className="text-muted-foreground">{email}</span>
            <form action="/auth/logout" method="post">
              <button
                className="hover:bg-muted rounded-md border px-2.5 py-1"
                type="submit"
              >
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>
      <main
        className="mx-auto w-full max-w-6xl flex-1 space-y-6 px-4 py-6 outline-none"
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
      >
        {children}
      </main>
    </div>
  );
}
