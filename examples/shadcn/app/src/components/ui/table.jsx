import * as React from "react";
import { cn } from "../../lib/utils.js";

export const Table = React.forwardRef(({ className, ...p }, ref) => (
  <div className="relative w-full overflow-auto">
    <table ref={ref} className={cn("w-full caption-bottom text-sm", className)} {...p} />
  </div>
));
export const TableHeader = React.forwardRef(({ className, ...p }, ref) => <thead ref={ref} className={cn("[&_tr]:border-b", className)} {...p} />);
export const TableBody = React.forwardRef(({ className, ...p }, ref) => <tbody ref={ref} className={cn("[&_tr:last-child]:border-0", className)} {...p} />);
export const TableFooter = React.forwardRef(({ className, ...p }, ref) => <tfoot ref={ref} className={cn("border-t bg-muted/50 font-medium", className)} {...p} />);
export const TableRow = React.forwardRef(({ className, ...p }, ref) => (
  <tr ref={ref} className={cn("border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted", className)} {...p} />
));
export const TableHead = React.forwardRef(({ className, ...p }, ref) => (
  <th ref={ref} className={cn("h-10 px-3 text-left align-middle text-xs font-medium uppercase tracking-wide text-muted-foreground", className)} {...p} />
));
export const TableCell = React.forwardRef(({ className, ...p }, ref) => (
  <td ref={ref} className={cn("p-3 align-middle", className)} {...p} />
));
export const TableCaption = React.forwardRef(({ className, ...p }, ref) => (
  <caption ref={ref} className={cn("mt-4 text-sm text-muted-foreground", className)} {...p} />
));
