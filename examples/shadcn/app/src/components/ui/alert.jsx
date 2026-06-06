import * as React from "react";
import { cva } from "class-variance-authority";
import { cn } from "../../lib/utils.js";

const alertVariants = cva(
  "relative w-full rounded-lg border p-4 [&>svg]:absolute [&>svg]:left-4 [&>svg]:top-4 [&>svg]:size-5 [&>svg~*]:pl-8",
  {
    variants: {
      variant: {
        default: "bg-card text-card-foreground",
        destructive: "border-destructive/50 text-destructive [&>svg]:text-destructive",
        success: "border-success/50 text-success [&>svg]:text-success",
        info: "border-primary/50 text-primary [&>svg]:text-primary",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export const Alert = React.forwardRef(({ className, variant, ...p }, ref) => (
  <div ref={ref} role="alert" className={cn(alertVariants({ variant }), className)} {...p} />
));
export const AlertTitle = React.forwardRef(({ className, ...p }, ref) => (
  <h5 ref={ref} className={cn("mb-1 font-medium leading-none tracking-tight", className)} {...p} />
));
export const AlertDescription = React.forwardRef(({ className, ...p }, ref) => (
  <div ref={ref} className={cn("text-sm opacity-90 [&_p]:leading-relaxed", className)} {...p} />
));
