// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { ComposerPendingImageTile } from "./ComposerPendingImageTile";
import { DraftId } from "../../composerDraftStore";
import {
  prepareComposerImages,
  prepareDraftImages,
  reserveComposerImages,
} from "./composerImageIntake";
import {
  countPreparingComposerImages,
  movePreparingComposerImages,
} from "./preparingComposerImages";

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

it("delivers each image to the place its draft has when the image is ready", async () => {
  const from = DraftId.make("from");
  const to = DraftId.make("to");
  const delivered: unknown[] = [];
  const result = await prepareDraftImages(
    {
      files: [png("first.png"), png("second.png"), png("broken.png")],
      target: from,
      addImage: (target, image) => delivered.push([target, image.name]),
    },
    async (file) => {
      if (file.name === "second.png") {
        expect(countPreparingComposerImages(from)).toBe(2);
        movePreparingComposerImages(from, to, to);
        expect(countPreparingComposerImages(from)).toBe(0);
        expect(countPreparingComposerImages(to)).toBe(2);
      }
      return file.name === "broken.png"
        ? { ok: false, reason: "unreadable" }
        : { ok: true, file, recompressed: false };
    },
  );
  expect(delivered).toEqual([
    [from, "first.png"],
    [to, "second.png"],
  ]);
  expect(result).toEqual({
    error: "'broken.png' could not be read as an image.",
    draftMoved: true,
  });
  expect(countPreparingComposerImages(to)).toBe(0);
});
