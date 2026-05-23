/**
 * P0 — package-entry test. Proves the FoundryNodeEngine library is importable and
 * test-reachable through the platform UI's vitest harness (the `@/...`
 * alias resolves) before any runtime code lands. Every later phase adds its
 * own colocated `*.test.ts`; this file guards the package skeleton itself.
 */
import { describe, it, expect } from "vitest";
import { FOUNDRY_NODE_ENGINE_VERSION } from "@/index";

describe("foundry-node-engine package entry (P0)", () => {
  it("exposes a semver-shaped version constant", () => {
    expect(FOUNDRY_NODE_ENGINE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
