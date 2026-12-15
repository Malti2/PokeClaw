import { describe, expect, test } from "bun:test";
import {
  filterSnapshot,
  flattenSnapshot,
  isClickable,
  parsePointOrElement,
  rememberSnapshot,
  uiSnapshotTool,
  uiWaitTool,
  type UiNode,
} from "../src/tools/ui";
import { screenshotTool } from "../src/tools/screenshot";
import { macAppsTool, macWindowsTool } from "../src/tools/macos";
import { ToolManager } from "../src/tools/manager";
import { runMacHelper, type MacPermissions } from "../src/macos/bridge";

const sampleTree: UiNode[] = [
  {
    i: 1,
    role: "window",
    name: "Safari",
    x: 0,
    y: 0,
    w: 1200,
    h: 800,
    path: "pid:100/w:0",
    kids: [
      {
        i: 1,
        role: "text field",
        name: "Address",
        value: "https://poke.com",
        x: 200,
        y: 40,
        w: 400,
        h: 30,
        focused: true,
        path: "pid:100/w:0/0",
        kids: [],
      },
      {
        i: 2,
        role: "group",
        name: "Custom Action",
        x: 700,
        y: 40,
        w: 60,
        h: 30,
        actions: ["AXPress"],
        path: "pid:100/w:0/1",
        kids: [],
      },
      {
        i: 3,
        role: "static text",
        name: "Welcome",
        x: 20,
        y: 120,
        w: 200,
        h: 24,
        path: "pid:100/w:0/2",
        kids: [],
      },
    ],
  },
];

describe("macOS Computer Use helpers", () => {
  test("isClickable recognizes AXPress action even on generic roles", () => {
    expect(isClickable("group")).toBe(false);
    expect(isClickable("group", ["AXPress"])).toBe(true);
    expect(isClickable("search field")).toBe(true);
  });

  test("filterSnapshot supports interactiveOnly and query matching value/name/role", () => {
    const flat = flattenSnapshot(sampleTree);
    const interactive = filterSnapshot(flat, { interactiveOnly: true });
    expect(interactive.map((n) => n.name)).toEqual(["Address", "Custom Action"]);

    const byVal = filterSnapshot(flat, { query: "poke.com" });
    expect(byVal.map((n) => n.name)).toEqual(["Address"]);
  });

  test("parsePointOrElement resolves element centers (incl. negative multi-monitor coords) and raw x,y coords", () => {
    const flat = flattenSnapshot(sampleTree);
    rememberSnapshot(flat, "Safari");
    expect(parsePointOrElement("e2")).toEqual({ x: 400, y: 55 });
    expect(parsePointOrElement("123, 456")).toEqual({ x: 123, y: 456 });
    expect(parsePointOrElement("e999")).toBeNull();

    // Negative X/Y on a left/top secondary display must still resolve
    rememberSnapshot([
      {
        id: "e1",
        i: 1,
        depth: 0,
        clickable: true,
        role: "button",
        name: "LeftScreenBtn",
        x: -1200,
        y: -200,
        w: 100,
        h: 40,
        path: "pid:1/w:0/0",
        kids: [],
      },
    ]);
    expect(parsePointOrElement("e1")).toEqual({ x: -1150, y: -180 });
  });

  test("ui_wait requires write permission like ui_snapshot", () => {
    expect(uiWaitTool.permission).toBe("write");
  });

  test("ToolManager registers all macOS computer use and memory tools", () => {
    const mgr = new ToolManager({ workspaceDir: "/tmp/pokeclaw-test-ws" });
    const names = new Set(mgr.list().map((t) => t.name));
    for (const expected of [
      "screenshot",
      "ui_snapshot",
      "ui_click",
      "ui_type",
      "ui_hotkey",
      "ui_scroll",
      "ui_drag",
      "ui_wait",
      "mac_apps",
      "mac_windows",
      "clipboard",
      "memory_read",
      "memory_write",
      "memory_search",
    ]) {
      expect(names.has(expected)).toBe(true);
    }
  });

  test("ui_wait sleeps for short ms", async () => {
    const t0 = Date.now();
    const res = await uiWaitTool.handler({ ms: 80 }, { cwd: process.cwd() });
    expect(res.isError).toBeFalsy();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(60);
  });
});

if (process.platform === "darwin") {
  describe("macOS native helper live integration", () => {
    test("permissions check succeeds and reports displays", async () => {
      const res = await runMacHelper<MacPermissions>(["permissions"]);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(typeof res.data.accessibility).toBe("boolean");
        expect(typeof res.data.screenRecording).toBe("boolean");
        expect(Array.isArray(res.data.screens)).toBe(true);
      }
    });

    test("mac_apps and mac_windows list live macOS state", async () => {
      const apps = await macAppsTool.handler({ action: "list" }, { cwd: process.cwd() });
      expect(apps.isError).toBeFalsy();
      expect(apps.output).toContain("Running apps");

      const wins = await macWindowsTool.handler({ action: "list" }, { cwd: process.cwd() });
      expect(wins.isError).toBeFalsy();
    });

    test("ui_snapshot and annotated screenshot work end-to-end", async () => {
      const snap = await uiSnapshotTool.handler({ interactiveOnly: "true", maxDepth: 4 }, { cwd: process.cwd() });
      expect(snap.isError).toBeFalsy();
      expect(snap.output).toContain("UI snapshot for");

      const shot = await screenshotTool.handler(
        { annotate: "true", format: "jpeg", maxWidth: 1024 },
        { cwd: process.cwd() },
      );
      expect(shot.isError).toBeFalsy();
      expect(shot.images?.length).toBe(1);
      expect(shot.images?.[0].mimeType).toBe("image/jpeg");
      expect(shot.output).toContain("logical screen");
    });
  });
}
