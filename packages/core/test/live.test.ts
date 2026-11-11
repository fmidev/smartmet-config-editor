import { describe, expect, it } from "vitest";
import { loadCluster, PathMapper } from "../src/cluster.js";
import { liveCheck } from "../src/live.js";
import { tree } from "./helpers.js";

describe("live checks", () => {
  it("compares configured producers with what each host has loaded", async () => {
    const root = tree({
      "backend.conf": `
port = 8088;
engines: {
  sputnik: { configfile = "sputnik/$(HOSTNAME).conf"; };
  querydata: { configfile = "querydata.conf"; };
  grid: { configfile = "grid-engine.conf"; };
};`,
      "sputnik/h1.conf": "x = 1;\n",
      "sputnik/h2.conf": "x = 1;\n",
      "querydata.conf": 'producers = ["a", "b", "c"];\na: { directory = "/d"; pattern = "x"; };\nb: { directory = "/d"; pattern = "x"; };\nc: { directory = "/d"; pattern = "x"; };\n',
      "grid-engine.conf": 'smartmet : { engine : { grid : { query-server : { producerFile = "%(DIR)/producers.csv" } } } }\n',
      "producers.csv": "NOWCAST:1;FORECAST:1\nX:2\n",
    });
    const spec = { name: "test", root };
    const cluster = loadCluster(spec, new PathMapper([spec]));
    const urls: string[] = [];
    const findings = await liveCheck(cluster, {
      fetch: async (url) => {
        urls.push(url);
        if (url.includes("h2")) throw new Error("connection refused");
        const table = url.includes("what=producers")
          ? [
              { Producer: "a", NumberOfLoadedFiles: 2 },
              { Producer: "b", NumberOfLoadedFiles: 0 },
            ]
          : [{ ProducerName: "NOWCAST" }, { ProducerName: "FORECAST" }, { ProducerName: "EXTRA" }];
        return { ok: true, status: 200, json: async () => table };
      },
    });
    expect(urls[0]).toBe("http://h1:8088/admin?what=producers&format=json");
    expect(findings.map((f) => `${f.rule} ${f.hosts?.join()} ${f.message.split(" ").slice(0, 4).join(" ")}`).sort()).toEqual([
      "live-grid-producer-no-content h1 grid producer X is",
      "live-grid-producer-unserved h1 the content server on",
      "live-producer-missing h1 querydata producer c is",
      "live-producer-no-data h1 querydata producer b has",
      "live-unreachable h2 h2: http://h2:8088/admin?what=gridproducers failed: connection",
      "live-unreachable h2 h2: http://h2:8088/admin?what=producers failed: connection",
    ]);
  });
});
