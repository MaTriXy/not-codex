// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { ComposerPendingImageTile } from "./ComposerPendingImageTile";
import { prepareComposerImages, reserveComposerImages } from "./composerImageIntake";

const png = (name: string) => new File([name], name, { type: "image/png" });

it("hands over each image under its reserved ID before the next one is prepared", async () => {
  const reserved = reserveComposerImages([png("a.png"), png("b.png")]);
  const events: string[] = [];
  const result = await prepareComposerImages(
    reserved,
    {
      onReady: (image) => events.push(`ready ${image.id === reserved[0]!.id ? "a" : "b"}`),
      onSettled: (image) => events.push(`settled ${image.name}`),
    },
    async (file) => {
      events.push(`prepare ${file.name}`);
      return { ok: true, file, recompressed: false };
    },
  );
  expect(result).toBeNull();
  expect(events).toEqual([
    "prepare a.png",
    "ready a",
    "settled a.png",
    "prepare b.png",
    "ready b",
    "settled b.png",
  ]);
});

it("settles a failed image and still delivers the ones behind it", async () => {
  const onReady = vi.fn();
  const onSettled = vi.fn();
  const error = await prepareComposerImages(
    reserveComposerImages([png("broken.png"), png("big.png"), png("ok.png")]),
    { onReady, onSettled },
    async (file) => {
      if (file.name === "broken.png") throw new Error("decode");
      return file.name === "big.png"
        ? { ok: false, reason: "too-large" }
        : { ok: true, file, recompressed: false };
    },
  );
  expect(error).toBe("'big.png' is too large to attach, even after compression.");
  expect(onReady.mock.calls.map(([image]) => image.name)).toEqual(["ok.png"]);
  expect(onSettled).toHaveBeenCalledTimes(3);
});

it("announces the pending tile without offering any action", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    act(() => root.render(<ComposerPendingImageTile name="a.png" />));
    expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(host.querySelector('[aria-label="Preparing a.png"]')).not.toBeNull();
    expect(host.querySelector("button")).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
