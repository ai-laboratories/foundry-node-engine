import { cn } from "../../lib/utils.js";

// shadcn/ui Skeleton — a pulsing placeholder block on the muted token.
function Skeleton({ className, ...props }) {
  return <div className={cn("animate-pulse rounded-md bg-muted", className)} {...props} />;
}

export { Skeleton };
