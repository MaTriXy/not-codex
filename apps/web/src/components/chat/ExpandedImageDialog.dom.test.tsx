// @vitest-environment happy-dom
import { act, StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ExpandedImageDialog } from "./ExpandedImageDialog";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";

const images = ["one", "two", "three"].map((name) => ({ name, src: `data:image/png,${name}` }));

// The chat view mounts the viewer the same way: conditionally.
function Host({ previewImages = images }: { previewImages?: ExpandedImagePreview["images"] }) {
  const [preview, setPreview] = useState<ExpandedImagePreview | null>(null);
  return (
    <>
      <button type="button">Before</button>
      <button
        type="button"
        data-opener
        onClick={() => setPreview({ images: previewImages, index: 0 })}
      >
        Open
      </button>
      {preview && <ExpandedImageDialog preview={preview} onClose={() => setPreview(null)} />}
    </>
  );
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const popup = () => document.querySelector<HTMLElement>('[data-slot="media-dialog-popup"]');
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

async function open(previewImages?: ExpandedImagePreview["images"]) {
  act(() =>
    root.render(
      <StrictMode>
        <Host {...(previewImages ? { previewImages } : {})} />
      </StrictMode>,
    ),
  );
  const opener = host.querySelector<HTMLButtonElement>("[data-opener]")!;
  opener.focus();
  act(() => opener.click());
  await settle();
  return opener;
}

function press(key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => void document.activeElement!.dispatchEvent(event));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("focuses the viewer, and Escape closes only the viewer and returns focus", async () => {
  const opener = await open();
  expect(popup()?.getAttribute("role")).toBe("dialog");
  expect(document.activeElement).toBe(popup());

  const onWindowKeyDown = vi.fn((event: KeyboardEvent) => event.defaultPrevented);
  window.addEventListener("keydown", onWindowKeyDown);
  press("Escape");
  window.removeEventListener("keydown", onWindowKeyDown);
  expect(onWindowKeyDown.mock.results.every((result) => result.value === true)).toBe(true);
  expect(popup()).toBeNull();
  expect(document.activeElement).toBe(opener);
  await settle();
  expect(document.activeElement).toBe(opener);
});

it("returns focus from the close button and from the backdrop", async () => {
  const opener = await open();
  act(() =>
    popup()!.querySelector<HTMLButtonElement>('[aria-label="Close image preview"]')!.click(),
  );
  await settle();
  expect(popup()).toBeNull();
  expect(document.activeElement).toBe(opener);

  act(() => opener.click());
  await settle();
  const viewport = document.querySelector<HTMLElement>('[data-slot="dialog-viewport"]')!;
  act(() => {
    viewport.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0 }),
    );
    viewport.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    viewport.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    viewport.click();
  });
  await settle();
  expect(popup()).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it("changes the image with the arrow keys, also past both ends", async () => {
  await open();
  const shown = () => popup()!.querySelector("img")!.alt;
  expect(shown()).toBe("one");
  for (const expected of ["three", "two", "one", "three", "two"]) {
    press("ArrowLeft");
    expect(shown()).toBe(expected);
  }
  press("ArrowRight");
  expect(shown()).toBe("three");
  press("ArrowRight");
  expect(shown()).toBe("one");
});

it("keeps focus inside while it is open", async () => {
  await open(images.slice(0, 1));
  expect(popup()!.querySelector('[aria-label="Next image"]')).toBeNull();
  const outside = host.querySelector("button")!;
  expect(outside.closest('[aria-hidden="true"], [inert]')).not.toBeNull();
  // Base UI puts focus guards around the popup that send Tab back inside.
  expect(document.querySelectorAll("[data-base-ui-focus-guard]").length).toBeGreaterThanOrEqual(2);
});
