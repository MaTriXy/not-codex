import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@notcodex/contracts";

import type { ComposerImageAttachment } from "../../composerDraftStore";
import { prepareImageForAttachment } from "../../lib/imageCompression";
import { randomUUID } from "../../lib/utils";

/** An accepted image that is still being read or compressed. Never persisted or sent. */
export interface PendingComposerImage {
  readonly id: string;
  readonly name: string;
}

/** Reserves one tile per accepted file. The ready image keeps the same ID. */
export function reserveComposerImages(files: ReadonlyArray<File>) {
  return files.map((file) => ({ id: randomUUID(), name: file.name || "image", file }));
}

/**
 * Prepares images one at a time, to bound memory, and hands over each result as
 * soon as it exists. `onSettled` runs exactly once per image, also on failure.
 * Resolves to the last failure message, if any.
 */
export async function prepareComposerImages(
  reserved: ReturnType<typeof reserveComposerImages>,
  callbacks: {
    readonly onReady: (image: ComposerImageAttachment) => void;
    readonly onSettled: (image: PendingComposerImage) => void;
  },
  prepare: typeof prepareImageForAttachment = prepareImageForAttachment,
): Promise<string | null> {
  let error: string | null = null;
  for (const pending of reserved) {
    try {
      // Images over the wire cap are downscaled to fit rather than
      // refused; files already within it pass through byte-for-byte.
      const result = await prepare(pending.file, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES);
      if (!result.ok) {
        error =
          result.reason === "unreadable"
            ? `'${pending.name}' could not be read as an image.`
            : `'${pending.name}' is too large to attach, even after compression.`;
        continue;
      }
      callbacks.onReady({
        type: "image",
        id: pending.id,
        name: result.file.name || "image",
        mimeType: result.file.type,
        sizeBytes: result.file.size,
        previewUrl: URL.createObjectURL(result.file),
        file: result.file,
      });
    } catch {
      // One broken file must not strand the tiles behind it.
      error = `'${pending.name}' could not be read as an image.`;
    } finally {
      callbacks.onSettled(pending);
    }
  }
  return error;
}
