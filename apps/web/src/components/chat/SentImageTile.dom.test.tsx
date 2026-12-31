// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ChatImageAttachment } from "../../types";
import { SentImageTile } from "./SentImageTile";

let host: HTMLElement;
let root: Root;
const onExpand = vi.fn();

const image = (previewUrl?: string): ChatImageAttachment => ({
  type: "image",
  id: "image-1",
  name: "screen.png",
  mimeType: "image/png",
  sizeBytes: 1,
  ...(previewUrl ? { previewUrl } : {}),
});
const render = (previewUrl?: string, inGrid = true) =>
  act(() =>
    root.render(<SentImageTile image={image(previewUrl)} inGrid={inGrid} onExpand={onExpand} />),
  );
const fail = () => act(() => host.querySelector("img")!.dispatchEvent(new Event("error")));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onExpand.mockClear();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("reserves the same shape for loaded, failed and missing images", () => {
  render("data:image/png;base64,a");
  const shape = host.firstElementChild!.className;
  expect(shape).toContain("aspect-[16/10]");
  fail();
  expect(host.firstElementChild!.className).toBe(shape);
  render();
  expect(host.firstElementChild!.className).toBe(shape);
  expect(host.textContent).toBe("screen.png");
});

it("keeps the natural shape of a single image", () => {
  render("data:image/png;base64,a", false);
  expect(host.firstElementChild!.className).not.toContain("aspect-");
  act(() => host.querySelector("button")!.click());
  expect(onExpand).toHaveBeenCalledOnce();
});

it("shows the file name instead of a broken frame and can try again", () => {
  render("data:image/png;base64,a");
  fail();
  expect(host.querySelector("img")).toBeNull();
  expect(host.textContent).toBe("screen.png");
  act(() => host.querySelector("button")!.click());
  expect(host.querySelector("img")).not.toBeNull();
  expect(onExpand).not.toHaveBeenCalled();
  fail();
  act(() => window.dispatchEvent(new Event("online")));
  expect(host.querySelector("img")).not.toBeNull();
  fail();
  render("data:image/png;base64,b");
  expect(host.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,b");
});
