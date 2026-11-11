import { describe, expect, it } from "vitest";
import { maskLines } from "../src/mask.js";

describe("masking secrets in text", () => {
  it("masks the usual forms", () => {
    const text = [
      'password = "pw1";',
      "GEONAMES_DB_PASSWORD = \"pw2\"",
      "export PGPASSWORD=pw3",
      'conn = "host=db user=u4 password=pw4 dbname=x";',
      '{ "apikey": "pw5", "name": "visible" }',
      "url = \"postgresql://u6:pw6@db/x\";",
      "plain = 1;",
    ].join("\n");
    const out = maskLines(text);
    for (const s of ["pw1", "pw2", "pw3", "pw4", "u4", "pw5", "pw6"]) expect(out).not.toContain(s);
    expect(out).toContain('"visible"');
    expect(out).toContain("dbname=x");
    expect(out).toContain("plain = 1;");
  });
});
