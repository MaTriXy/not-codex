import { describe, expect, it, vi } from "vite-plus/test";

import {
  subscribeOncePerTask,
  readExpandedDirectories,
  writeExpandedDirectories,
  areAllDirectoriesExpanded,
  setAllDirectoriesExpanded,
} from "./fileTreeExpansion";

type FakeDirectoryItem = {
  isDirectory: () => true;
  isExpanded: () => boolean;
  expand: () => void;
  collapse: () => void;
};

function makeModel(expanded: Record<string, boolean>) {
  const items = new Map<string, FakeDirectoryItem>();
  return {
    getItem: (path: string) => {
      const existing = items.get(path);
      if (existing !== undefined) return existing;
      const item: FakeDirectoryItem = {
        isDirectory: () => true,
        isExpanded: () => expanded[path] ?? false,
        expand: () => {
          expanded[path] = true;
        },
        collapse: () => {
          expanded[path] = false;
        },
      };
      items.set(path, item);
      return item;
    },
  };
}

describe("file tree expansion", () => {
  it("requires at least one directory and detects whether all are expanded", () => {
    const model = makeModel({ "src/": true, "test/": true });
    expect(areAllDirectoriesExpanded(model, [])).toBe(false);
    expect(areAllDirectoriesExpanded(model, ["src/", "test/"])).toBe(true);
    expect(
      areAllDirectoriesExpanded(makeModel({ "src/": true, "test/": false }), ["src/", "test/"]),
    ).toBe(false);
  });

  it("expands and collapses every directory", () => {
    const expanded = { "src/": true, "test/": false };
    const model = makeModel(expanded);
    setAllDirectoriesExpanded(model, ["src/", "test/"], true);
    expect(expanded).toEqual({ "src/": true, "test/": true });
    setAllDirectoriesExpanded(model, ["src/", "test/"], false);
    expect(expanded).toEqual({ "src/": false, "test/": false });
  });

  it("skips directories already at the requested state", () => {
    const model = makeModel({ "src/": true });
    const item = model.getItem("src/");
    const collapse = vi.spyOn(item, "collapse");
    setAllDirectoriesExpanded(model, ["src/"], true);
    expect(collapse).not.toHaveBeenCalled();
  });
});

it("coalesces folder changes and ignores events queued before cleanup", async () => {
  let emit = () => {};
  const listener = vi.fn();
  const unsubscribe = subscribeOncePerTask(
    {
      subscribe(callback) {
        emit = callback;
        return () => {};
      },
    },
    listener,
  );
  for (let i = 0; i < 1000; i++) emit();
  await Promise.resolve();
  expect(listener).toHaveBeenCalledTimes(1);
  emit();
  unsubscribe();
  await Promise.resolve();
  expect(listener).toHaveBeenCalledTimes(1);
});

it("keeps shallow directories per device, including collapsed workspaces, with bounded history", () => {
  const folders = Array.from({ length: 120 }, (_, i) => "src/nested/" + i + "/");
  writeExpandedDirectories("one:/app", [...folders, "src/"]);
  writeExpandedDirectories("two:/app", []);
  expect(readExpandedDirectories("one:/app")).toHaveLength(100);
  expect(readExpandedDirectories("one:/app")?.[0]).toBe("src/");
  expect(readExpandedDirectories("two:/app")).toEqual([]);
  for (let i = 0; i < 19; i++) writeExpandedDirectories("three:/repo-" + i, ["a/"]);
  expect(readExpandedDirectories("one:/app")).toBeUndefined();
  expect(readExpandedDirectories("two:/app")).toEqual([]);
});
