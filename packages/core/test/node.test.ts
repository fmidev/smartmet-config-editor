import { describe, expect, it } from "vitest";
import { checkNodeVersion } from "../src/node.js";

describe("node version", () => {
  it("22 or newer passes; older gives a clear message", () => {
    expect(checkNodeVersion("22.12.0")).toBeUndefined();
    expect(checkNodeVersion("24.1.0")).toBeUndefined();
    expect(checkNodeVersion("20.18.1")).toBe("smack needs Node.js 22 or newer, this is 20.18.1 (on EL8/EL9: dnf module enable nodejs:22)");
  });
});
