import { useEffect, useState } from "react";
import type { ChatImageAttachment } from "../../types";
import { cn } from "~/lib/utils";

/**
 * One image of a sent message. In a grid every tile has the same reserved
 * shape, so the row keeps its height while images load, fail or are missing.
 */
export function SentImageTile({
  image,
  inGrid,
  onExpand,
}: {
  image: ChatImageAttachment;
  inGrid: boolean;
  onExpand: () => void;
}) {
  const url = image.previewUrl;
  // Keyed by URL, so a renewed URL gets a fresh attempt.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const failed = url !== undefined && failedUrl === url;

  useEffect(() => {
    if (!failed) return;
    const retry = () => setFailedUrl(null);
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [failed]);

  const fill = inGrid ? "absolute inset-0 size-full" : "min-w-0";
  const nameBox = cn(
    fill,
    "flex min-h-[72px] items-center justify-center px-2 py-3 text-center text-[11px] text-muted-foreground/70",
  );
  const name = <span className="line-clamp-3 min-w-0 wrap-anywhere">{image.name}</span>;

  return (
    <div
      className={cn(
        "relative min-w-0 overflow-hidden rounded-lg border border-border/80 bg-background/70",
        inGrid
          ? "aspect-[16/10]"
          : "flex min-h-[72px] w-fit min-w-[72px] max-w-full items-center justify-center",
      )}
    >
      {!url ? (
        <div className={nameBox}>{name}</div>
      ) : failed ? (
        <button
          type="button"
          className={cn(
            nameBox,
            "cursor-pointer hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
          )}
          aria-label={`${image.name} could not load. Try again`}
          title="Image could not load. Click to try again."
          onClick={() => setFailedUrl(null)}
        >
          {name}
        </button>
      ) : (
        <button
          type="button"
          className={cn(fill, "cursor-zoom-in")}
          aria-label={`Preview ${image.name}`}
          onClick={onExpand}
        >
          <img
            src={url}
            alt={image.name}
            className={
              inGrid ? "size-full object-cover" : "block h-auto max-h-[220px] w-auto max-w-full"
            }
            onError={() => setFailedUrl(url)}
          />
        </button>
      )}
    </div>
  );
}
