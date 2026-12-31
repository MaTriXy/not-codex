import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { memo, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { Button } from "../ui/button";
import { Dialog, DialogBackdrop, DialogPortal, DialogViewport } from "../ui/dialog";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";

interface ExpandedImageDialogProps {
  preview: ExpandedImagePreview;
  onClose: () => void;
}

export const ExpandedImageDialog = memo(function ExpandedImageDialog({
  preview,
  onClose,
}: ExpandedImageDialogProps) {
  const [imageOffset, setImageOffset] = useState(0);
  const imageCount = preview.images.length;
  const index = (((preview.index + imageOffset) % imageCount) + imageCount) % imageCount;
  const popupRef = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => {
    const element = document.activeElement;
    return element instanceof HTMLElement && element !== document.body
      ? { element, focusVisible: element.matches(":focus-visible") }
      : null;
  });

  // The host removes this component to close it, so Base UI cannot return focus.
  // Remove the dialog first: while it is open, it keeps focus inside.
  const close = () => {
    flushSync(onClose);
    if (opener?.element.isConnected) {
      opener.element.focus({ preventScroll: true, focusVisible: opener.focusVisible });
    }
  };

  const navigateImage = (direction: -1 | 1) => {
    setImageOffset((current) => current + direction);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (imageCount <= 1 || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    event.preventDefault();
    event.stopPropagation();
    navigateImage(event.key === "ArrowLeft" ? -1 : 1);
  };

  const item = preview.images[index];
  if (!item) return null;

  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return;
        // The dialog is gone before the window listeners run. Without this, they
        // would also act on the Escape that closed it.
        if (details.reason === "escape-key") {
          details.event.preventDefault();
          details.event.stopPropagation();
        }
        close();
      }}
    >
      <DialogPortal>
        <DialogBackdrop className="z-[60] bg-black/75 backdrop-blur-none [-webkit-app-region:no-drag] motion-reduce:transition-none" />
        <DialogViewport className="z-[60] flex cursor-zoom-out items-center justify-center px-4 py-6 [-webkit-app-region:no-drag]">
          <DialogPrimitive.Popup
            ref={popupRef}
            data-slot="media-dialog-popup"
            aria-label="Expanded image preview"
            className="max-h-[92vh] max-w-[92vw] cursor-auto outline-none"
            // Not the close button: it would show a focus ring while arrows change the image.
            initialFocus={popupRef}
            finalFocus={false}
            onKeyDown={onKeyDown}
          >
            {imageCount > 1 && (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="fixed left-2 top-1/2 z-20 -translate-y-1/2 text-white/90 hover:bg-white/10 hover:text-white sm:left-6"
                aria-label="Previous image"
                onClick={() => navigateImage(-1)}
              >
                <ChevronLeftIcon className="size-5" />
              </Button>
            )}
            <div className="relative isolate">
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                className="absolute right-2 top-2"
                onClick={close}
                aria-label="Close image preview"
              >
                <XIcon />
              </Button>
              <img
                src={item.src}
                alt={item.name}
                referrerPolicy="no-referrer"
                className="max-h-[86vh] max-w-[92vw] select-none rounded-lg border border-border/70 bg-background object-contain shadow-2xl"
                draggable={false}
              />
              <p className="mt-2 max-w-[92vw] truncate text-center text-xs text-white/80">
                {item.name}
                {imageCount > 1 ? ` (${index + 1}/${imageCount})` : ""}
              </p>
            </div>
            {imageCount > 1 && (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="fixed right-2 top-1/2 z-20 -translate-y-1/2 text-white/90 hover:bg-white/10 hover:text-white sm:right-6"
                aria-label="Next image"
                onClick={() => navigateImage(1)}
              >
                <ChevronRightIcon className="size-5" />
              </Button>
            )}
          </DialogPrimitive.Popup>
        </DialogViewport>
      </DialogPortal>
    </Dialog>
  );
});
