import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assetDir } from "../src/assets.js";

describe("asset directories", () => {
  it("a directory next to the bundle wins; else the source layout", () => {
    const top = mkdtempSync(join(tmpdir(), "smack-assets-"));
    const here = join(top, "share");
    mkdirSync(here);
    expect(assetDir(here, "ui", "../dev/ui")).toBe(join(top, "dev/ui"));
    mkdirSync(join(here, "ui"));
    expect(assetDir(here, "ui", "../dev/ui")).toBe(join(here, "ui"));
  });
});
