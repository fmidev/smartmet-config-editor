import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ModuleDto, StateDto } from "@smartmet-config-editor/server/dto";

const edit = vi.fn(async (_req: unknown) => ({ ok: true, changed: [{ cluster: "c", path: "backend.conf", hash: "h2" }] }));
const MODULE: ModuleDto = {
  cluster: "c",
  module: "server",
  file: "backend.conf",
  format: "libconfig",
  hosts: ["h1", "h2"],
  rows: [
    { path: "port", depth: 0, kind: "scalar", type: "int", value: "8080", default: "8080", findings: [], source: { path: "backend.conf", line: 1 } },
    { path: "verbose", depth: 0, kind: "scalar", type: "bool", default: "false", hostOverride: true, findings: [] },
    { path: "dbpass", depth: 0, kind: "scalar", type: "string", secret: true, value: "<secret>", findings: [] },
  ],
};
vi.mock("../src/api", () => ({
  api: {
    module: async () => MODULE,
    file: async () => ({ hash: "h1" }),
    edit,
  },
}));

const { Settings } = await import("../src/views/Settings");

const STATE: StateDto = {
  clusters: [
    { name: "c", roles: [{ name: "backend", main: "backend.conf", hosts: ["h1", "h2"] }], modules: [{ id: "server", file: "backend.conf", format: "libconfig", via: "" }], branch: "main", changed: [], counts: { error: 0, warning: 0, notice: 0 } },
    { name: "d", roles: [], modules: [{ id: "server", file: "backend.conf", format: "libconfig", via: "" }], branch: "main", changed: [], counts: { error: 0, warning: 0, notice: 0 } },
  ],
  schemas: [],
  user: "u",
  canUndo: false,
  canRedo: false,
  allowPush: false,
};

function setup() {
  const notify = vi.fn();
  render(<Settings state={STATE} cluster="c" path="backend.conf" go={() => {}} onChanged={async () => {}} notify={notify} />);
  return notify;
}

describe("settings view", () => {
  it("saves a typed value with the file's hash, also to another cluster", async () => {
    setup();
    await screen.findByText("port");
    fireEvent.click(screen.getAllByText("Edit")[0]);
    const input = screen.getByDisplayValue("8080");
    fireEvent.change(input, { target: { value: "9090" } });
    fireEvent.click(screen.getByLabelText("d"));
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(edit).toHaveBeenCalled());
    expect(edit.mock.calls[0][0]).toEqual({
      cluster: "c", path: "backend.conf", hash: "h1", op: "set", setting: "port", literal: { type: "int", value: 9090 }, alsoClusters: ["d"], hosts: undefined,
    });
  });

  it("sets a per-host value and never shows a secret", async () => {
    edit.mockClear();
    setup();
    await screen.findByText("verbose");
    expect(screen.queryByDisplayValue("<secret>")).toBeNull();
    fireEvent.click(screen.getAllByText("Set")[0]);
    fireEvent.click(screen.getByLabelText("h2"));
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(edit).toHaveBeenCalled());
    expect(edit.mock.calls[0][0]).toMatchObject({ setting: "verbose", literal: { type: "bool", value: false }, hosts: ["h2"], alsoClusters: [] });
  });
});
