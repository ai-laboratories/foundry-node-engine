import * as React from "react";
import { cn } from "../../lib/utils.js";

export const Card = React.forwardRef(({ className, ...p }, ref) => (
  <div ref={ref} className={cn("rounded-xl border bg-card text-card-foreground shadow-lg", className)} {...p} />
));
export const CardHeader = React.forwardRef(({ className, ...p }, ref) => (
  <div ref={ref} className={cn("flex flex-col space-y-1.5 p-6", className)} {...p} />
));
export const CardTitle = React.forwardRef(({ className, ...p }, ref) => (
  <h3 ref={ref} className={cn("font-semibold leading-none tracking-tight", className)} {...p} />
));
export const CardDescription = React.forwardRef(({ className, ...p }, ref) => (
  <p ref={ref} className={cn("text-sm text-muted-foreground", className)} {...p} />
));
export const CardContent = React.forwardRef(({ className, ...p }, ref) => (
  <div ref={ref} className={cn("p-6 pt-0", className)} {...p} />
));
export const CardFooter = React.forwardRef(({ className, ...p }, ref) => (
  <div ref={ref} className={cn("flex items-center p-6 pt-0", className)} {...p} />
));
