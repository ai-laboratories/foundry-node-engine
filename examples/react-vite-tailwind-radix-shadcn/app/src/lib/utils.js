import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

// shadcn's class-merge helper: clsx flattens conditional class lists, tailwind-merge
// dedupes conflicting Tailwind utilities (so a later `px-4` beats an earlier `px-2`).
export function cn(...inputs) {
  return twMerge(clsx(inputs));
}
