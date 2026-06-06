// A type-heavy module — enum, interface, and a constrained generic. Every type
// annotation here is erased on the fly by esbuild when the engine loads it;
// there is no `tsc`, no build step, no emitted .js on disk.
export enum Role {
  Admin = "admin",
  User = "user",
}

export interface Person {
  name: string;
  role: Role;
}

// a generic constrained to Person — pure TS, erased at load
export function greet<T extends Person>(p: T): string {
  return `${p.name} (${p.role})`;
}

export const people: Person[] = [
  { name: "Vasile", role: Role.Admin },
  { name: "Ada", role: Role.User },
];

// a `const` tuple sorted into a typed array — the kind of thing tsc would check
const nums = [3, 1, 2] as const;
export const sorted: number[] = [...nums].sort((a, b) => a - b);
