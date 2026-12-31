import { cn } from "@barrelsgd/ui/lib/utils";
import { Button as ButtonPrimitive } from "@base-ui/react/button";
import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import * as React from "react";

const buttonVariants = cva(
  "group/button focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:ring-3 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:ring-3 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/80",
        outline:
          "border-border bg-background hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50",
        secondary:
          "bg-secondary text-secondary-foreground aria-expanded:bg-secondary aria-expanded:text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)]",
        ghost:
          "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
        destructive:
          "bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:focus-visible:ring-destructive/40 dark:hover:bg-destructive/30",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default:
          "h-8 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 rounded-[min(var(--radius-md),12px)] px-2.5 text-[0.8rem] in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        // GrenMet — touch target size for salesbus / mobile-friendly actions
        touch:
          "min-h-12 rounded-md px-5 py-3 text-base has-data-[icon=inline-end]:px-4 has-data-[icon=inline-start]:px-4",
        icon: "size-8",
        "icon-xs":
          "size-6 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3",
        "icon-sm":
          "size-7 rounded-[min(var(--radius-md),12px)] in-data-[slot=button-group]:rounded-lg",
        "icon-lg": "size-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

interface LinkElementProps {
  children?: React.ReactNode;
  className?: string;
  href?: unknown;
}

/** The link this button should render as, if it was given one (anything with an `href`). */
function linkElement(
  asChild: boolean | undefined,
  children: React.ReactNode,
  render: ButtonPrimitive.Props["render"]
): React.ReactElement<LinkElementProps> | null {
  const candidate = asChild ? children : render;
  return React.isValidElement<LinkElementProps>(candidate) &&
    candidate.props.href !== undefined
    ? candidate
    : null;
}

function Button({
  className,
  variant = "default",
  size = "default",
  asChild,
  children,
  ...props
}: ButtonPrimitive.Props &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const buttonClass = cn(buttonVariants({ variant, size, className }));

  // A control that navigates must stay a link for keyboard and screen-reader
  // users. Base UI's button gives a non-native element role="button", so a
  // link is rendered itself with the button's styling instead.
  const link = linkElement(asChild, children, props.render);
  if (link) {
    const {
      render: _render,
      nativeButton: _nativeButton,
      focusableWhenDisabled: _focusable,
      type: _type,
      disabled: _disabled,
      ...linkProps
    } = props;
    return React.cloneElement(link, {
      ...(linkProps as Record<string, unknown>),
      className: cn(buttonClass, link.props.className),
      "data-slot": "button",
      // The text can stand in the link itself (`PaginationLink`): then it stays.
      children: asChild
        ? link.props.children
        : (children ?? link.props.children),
    } as LinkElementProps);
  }

  // Backward-compat: legacy call sites use `asChild` to render a child element
  // (e.g. a Next.js <Link>) as the button. Base UI expresses this via the
  // `render` prop + `nativeButton={false}`, so bridge the two here.
  if (asChild && React.isValidElement(children)) {
    const child = children as React.ReactElement<{
      children?: React.ReactNode;
    }>;
    return (
      <ButtonPrimitive
        className={buttonClass}
        data-slot="button"
        nativeButton={false}
        render={React.cloneElement(child, { children: undefined })}
        {...props}
      >
        {child.props.children}
      </ButtonPrimitive>
    );
  }

  return (
    <ButtonPrimitive className={buttonClass} data-slot="button" {...props}>
      {children}
    </ButtonPrimitive>
  );
}

export { Button, buttonVariants };
