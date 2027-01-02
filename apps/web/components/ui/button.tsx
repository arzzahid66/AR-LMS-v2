import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-semibold transition-[background-color,opacity,box-shadow,transform,border-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-safe:active:scale-[0.98] disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
  {
    variants: {
      variant: {
        default: "bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.45),0_6px_16px_-6px_var(--primary)] hover:opacity-95 hover:shadow-[inset_0_1px_0_rgb(255_255_255/0.45),0_10px_22px_-8px_var(--primary)]",
        outline: "border bg-card shadow-sm hover:border-primary/40 hover:bg-muted/60",
        // Destructive confirm (delete/reverse/revoke): solid danger, never the
        // brand gradient a Save button wears, so the eye cannot confuse them.
        destructive: "bg-danger-foreground text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.4),0_6px_16px_-6px_var(--danger-foreground)] hover:opacity-95",
        ghost: "hover:bg-muted",
      },
      size: {
        default: "min-h-11 px-4 py-2",
        sm: "min-h-9 px-3",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

function Button({
  className,
  variant,
  size,
  ...props
}: React.ComponentProps<"button"> & VariantProps<typeof buttonVariants>) {
  return <button className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}

export { Button, buttonVariants };
