import { describe, expect, it, vi } from "vite-plus/test";
import { buildFileMenuActions } from "./fileMenuActions";

function browserFile() {
  return {
    relativePath: "site/index.html",
    assetPreviewUri: "https://example.test/file",
    resolvedActiveMode: "preview",
    isIOS: false,
    canPreview: true,
    isBrowserFile: true,
    isImageFile: false,
    setMode: vi.fn(),
    copyPath: vi.fn(),
    refresh: vi.fn(),
    openBrowser: vi.fn(),
  } as const;
}
describe("file menu actions", () => {
  it("exposes browser actions on Android and dispatches against the selected file", () => {
    const file = browserFile();
    const actions = buildFileMenuActions(file);
    expect(actions.map((a) => a.title)).toEqual([
      "Preview",
      "Source",
      "Copy path",
      "Open in browser",
      "Refresh",
    ]);
    for (const action of actions) action.onPress();
    expect(file.setMode.mock.calls).toEqual([["preview"], ["source"]]);
    expect(file.copyPath).toHaveBeenCalledWith(file.relativePath);
    expect(file.openBrowser).toHaveBeenCalledWith(file.assetPreviewUri);
    expect(file.refresh).toHaveBeenCalledOnce();
  });
  it("retains Safari on iOS and hides unavailable actions", () => {
    const file = browserFile();
    expect(buildFileMenuActions({ ...file, isIOS: true }).map((a) => a.title)).toContain(
      "Open in Safari",
    );
    expect(
      buildFileMenuActions({ ...file, assetPreviewUri: null, resolvedActiveMode: "source" }).map(
        (a) => a.id,
      ),
    ).toEqual(["preview", "source", "copy-path"]);
    expect(
      buildFileMenuActions({ ...file, isBrowserFile: false, isImageFile: true }).map((a) => a.id),
    ).toEqual(["copy-path", "refresh"]);
    expect(
      buildFileMenuActions({ ...file, isBrowserFile: false, canPreview: false }).map((a) => a.id),
    ).toEqual(["copy-path"]);
    expect(buildFileMenuActions({ ...file, relativePath: null })).toEqual([]);
  });
});
