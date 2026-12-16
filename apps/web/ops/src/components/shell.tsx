import { Logo } from "@barrelsgd/gms/components/logo";
import { MAIN_CONTENT_ID } from "@barrelsgd/ui/components/ui/skip-link";
import Link from "next/link";

export function Shell({
  children,
  email,
  title,
  wall = false,
}: Readonly<{
  children: React.ReactNode;
  email: string;
  title: string;
  wall?: boolean;
}>) {
  if (wall) {
    // Wall screen (#3785): no chrome, no pointer targets; the whole width is the picture.
    return (
      <div className="flex min-h-screen cursor-none flex-col px-8 py-6">
        <p className="mb-4 text-4xl font-bold">{title}</p>
        <main
          className="w-full flex-1 outline-none"
          id={MAIN_CONTENT_ID}
          tabIndex={-1}
        >
          {children}
        </main>
      </div>
    );
  }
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
