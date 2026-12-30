import type { ReactNode } from "react";

interface AuthHeadingProps {
  readonly children?: ReactNode;
  readonly title: string;
}

export function AuthHeading({ children, title }: AuthHeadingProps) {
  return (
    <div className="space-y-2">
      <h1 className="text-foreground text-heading-base lg:text-heading-lg font-extrabold tracking-tight text-balance wrap-anywhere">
        {title}
      </h1>
      {children ? (
        <p className="text-muted-foreground text-body-base text-pretty">
          {children}
        </p>
      ) : null}
    </div>
  );
}

interface AuthColumnsProps {
  /** Below the form on a phone and a tablet, under the question on a wide screen. */
  readonly after?: ReactNode;
  /** The form: what the person does here. */
  readonly children: ReactNode;
  /** The question: the app, the heading and one sentence. */
  readonly intro: ReactNode;
}

/**
 * One sign-in step. A phone and an upright tablet read it top to bottom; from
 * 1024px (a desktop, or a tablet on its side) the question stands on the left and
 * the form on the right, so the form is in view without scrolling.
 */
export function AuthColumns({ after, children, intro }: AuthColumnsProps) {
  return (
    <div className="grid gap-6 lg:grid-cols-2 lg:grid-rows-[auto_1fr] lg:gap-x-16 lg:gap-y-10">
      <div className="min-w-0 space-y-6">{intro}</div>
      <div className="min-w-0 space-y-5 lg:col-start-2 lg:row-span-2 lg:row-start-1">
        {children}
      </div>
      {after ? <div className="min-w-0 max-lg:mt-2">{after}</div> : null}
    </div>
  );
}
