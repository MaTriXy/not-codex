import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS, type ThreadId } from "@notcodex/contracts";
import type { ChatComposerProps } from "./ChatComposer";
import { collapseExpandedComposerCursor } from "../../composer-logic";
import { stripInlineTerminalContextPlaceholders } from "../../lib/terminalContext";
import type { ComposerPromptEditorHandle } from "../ComposerPromptEditor";
import {
  composerAttachmentKey,
  composerTargetKey,
  composerFileNeedsReattach,
  hydrateImagesFromPersisted,
  type ComposerFileAttachment,
  type PersistedComposerFileAttachment,
  type PersistedComposerImageAttachment,
  useComposerDraftStore,
} from "../../composerDraftStore";
import {
  releaseAttachmentUpload,
  readAttachmentUpload,
  releasePersistedAttachmentUpload,
  verifyStashedAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import { compressImageForStash } from "../../lib/imageCompression";
import {
  MAX_STASH_ENTRIES,
  usePromptStashStore,
  partitionStashAttachments,
  type PromptStashEntry,
} from "../../promptStashStore";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { getTerminalFocusOwner } from "../../lib/terminalFocus";
import { resolveShortcutCommand } from "../../keybindings";
import { randomUUID } from "~/lib/utils";
import { toastManager } from "../ui/toast";

interface StashOptions extends Pick<
  ChatComposerProps,
  | "composerDraftTarget"
  | "environmentId"
  | "keybindings"
  | "terminalOpen"
  | "promptRef"
  | "activeThreadId"
> {
  blocked: boolean;
  prompt: string;
  composerMenuOpen: boolean;
  isComposerCollapsedMobile: boolean;
  isComposerModelPickerOpen: boolean;
  expandMobileComposer: () => void;
  setComposerCursor: (cursor: number) => void;
  setComposerTrigger: (trigger: null) => void;
  composerEditorRef: RefObject<ComposerPromptEditorHandle | null>;
  pendingImageCompressionsRef: RefObject<Map<ThreadId, number>>;
}

export function usePromptStash({
  composerDraftTarget,
  environmentId,
  keybindings,
  terminalOpen,
  promptRef,
  activeThreadId,
  blocked,
  prompt,
  composerMenuOpen,
  isComposerCollapsedMobile,
  isComposerModelPickerOpen,
  expandMobileComposer,
  setComposerCursor,
  setComposerTrigger,
  composerEditorRef,
  pendingImageCompressionsRef,
}: StashOptions) {
  const targetKey = composerTargetKey(composerDraftTarget);
  const composerDraftTargetKeyRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    composerDraftTargetKeyRef.current = blocked ? null : targetKey;
    return () => {
      composerDraftTargetKeyRef.current = null;
    };
  }, [targetKey, blocked]);
  const [isStashMenuOpen, setIsStashMenuOpen] = useState(false);
  const [stashPulse, setStashPulse] = useState<{ key: number; active: boolean }>({
    key: 0,
    active: false,
  });
  const stashPulseKeyRef = useRef(0);
  const stashPulseTimeoutRef = useRef<number | null>(null);
  /**
   * Snapshots currently being encoded, keyed by target+prompt+image ids.
   * Keyed rather than boolean so a genuinely different prompt (or a different
   * thread) can still be stashed while an earlier encode is running.
   */
  const stashInFlightRef = useRef<Set<string>>(new Set());
  const stashQueue = usePromptStashStore((state) => state.entries);
  const stashEntryToQueue = usePromptStashStore((state) => state.stashEntry);
  const takeStashEntry = usePromptStashStore((state) => state.takeEntry);
  const finalizeStashEntryImages = usePromptStashStore((state) => state.finalizeEntryImages);

  useEffect(() => {
    return () => {
      if (stashPulseTimeoutRef.current !== null) {
        window.clearTimeout(stashPulseTimeoutRef.current);
      }
    };
  }, []);

  /** Briefly highlight the badge so the save registers without a flourish. */
  const pulseStashBadge = useCallback(() => {
    stashPulseKeyRef.current += 1;
    setStashPulse({ key: stashPulseKeyRef.current, active: true });
    if (stashPulseTimeoutRef.current !== null) {
      window.clearTimeout(stashPulseTimeoutRef.current);
    }
    stashPulseTimeoutRef.current = window.setTimeout(() => {
      stashPulseTimeoutRef.current = null;
      setStashPulse((current) => ({ ...current, active: false }));
    }, 1200);
  }, []);

  const restoreStashEntry = useCallback(
    async (menuEntry: PromptStashEntry) => {
      if (menuEntry.pendingImageCount) {
        toastManager.add({ type: "info", title: "Wait for the stashed images to finish saving" });
        return;
      }
      const filesToVerify = menuEntry.files ?? [];
      if (filesToVerify.some((file) => file.environmentId !== environmentId)) {
        toastManager.add({
          type: "error",
          title: "Stashed files belong to another environment",
          description: "Restore this prompt in the environment that received its files.",
        });
        return;
      }
      setIsStashMenuOpen(false);

      // The server sweeps pending uploads after 24 hours, so ask before
      // reattaching. An expired upload restores as a needs-reattach row
      // instead of a reference the next send would fail to verify. Verify
      // BEFORE taking: the take removes the entry from durable storage, and a
      // tab closed during this await must still find it there after reload.
      const verifications = await Promise.all(
        filesToVerify.map((file) =>
          verifyStashedAttachmentUpload({ environmentId, attachmentId: file.attachmentId }),
        ),
      );
      const expiredAttachmentIds = new Set(
        filesToVerify
          .filter((_, index) => verifications[index]?.status === "missing")
          .map((file) => file.attachmentId),
      );

      // A thread switch during the verify await would mix the new thread's
      // prompt with this invocation's captured target. Nothing was taken yet,
      // so abort and leave the entry restorable where the user now is.
      if (composerTargetKey(composerDraftTarget) !== composerDraftTargetKeyRef.current) {
        return;
      }

      if (verifications.some((result) => result.status === "failed")) {
        toastManager.add({
          type: "warning",
          title: "Could not check the stashed files",
          description: "Reconnect and try again. The prompt is still in the stash.",
        });
        return;
      }
      const {
        getComposerDraft,
        setPrompt: setComposerDraftPrompt,
        addFiles: addComposerDraftFiles,
        addImages: addComposerDraftImages,
      } = useComposerDraftStore.getState();
      const draft = getComposerDraft(composerDraftTarget);
      const composerFilesNow = draft?.files ?? [];
      const composerImagesNow = draft?.images ?? [];
      const fileKeys = new Set(composerFilesNow.map(composerAttachmentKey));
      const imageKeys = new Set(composerImagesNow.map(composerAttachmentKey));
      for (const file of filesToVerify) fileKeys.add(composerAttachmentKey(file));
      for (const image of menuEntry.attachments) imageKeys.add(composerAttachmentKey(image));
      if (fileKeys.size + imageKeys.size > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
        toastManager.add({
          type: "warning",
          title: "Too many attachments to restore",
          description: "Remove some attachments and try again. The prompt is still in the stash.",
        });
        return;
      }

      // The take is also the double-activation guard (click + Enter): the
      // second caller finds the entry gone and stops here.
      const { entry, durable } = takeStashEntry(menuEntry.id);
      if (!entry) return;
      if (!durable) {
        toastManager.add({
          type: "warning",
          title: "Restored prompt may reappear in the stash",
          description:
            "Browser storage rejected the update, so this entry could still be there after a reload.",
          data: { hideCopyButton: true },
        });
      }

      const currentPrompt = draft?.prompt ?? promptRef.current;
      // An image-only stash must not append blank lines to whatever is
      // already in the composer.
      const nextPrompt =
        entry.prompt.length === 0
          ? currentPrompt
          : currentPrompt.trim().length
            ? `${currentPrompt.replace(/\s+$/, "")}\n\n${entry.prompt}`
            : entry.prompt;
      const promptChanged = nextPrompt !== currentPrompt;
      if (promptChanged) {
        promptRef.current = nextPrompt;
        setComposerDraftPrompt(composerDraftTarget, nextPrompt);
        setComposerCursor(collapseExpandedComposerCursor(nextPrompt, nextPrompt.length));
        setComposerTrigger(null);
      }

      const expiredFileNames: string[] = [];
      const restoredFiles: ComposerFileAttachment[] = [];
      const activeUploads = new Set(composerFilesNow.map((file) => file.uploadedAttachmentId));
      for (const file of entry.files ?? []) {
        const expired = expiredAttachmentIds.has(file.attachmentId);
        const duplicate = composerFilesNow.find(
          (current) =>
            current.id === file.id ||
            composerAttachmentKey(current) === composerAttachmentKey(file),
        );
        if (duplicate && !composerFileNeedsReattach(duplicate)) {
          if (durable && !expired && !activeUploads.has(file.attachmentId))
            releasePersistedAttachmentUpload(file);
          continue;
        }
        if (expired) expiredFileNames.push(file.name);
        restoredFiles.push({
          type: "file",
          file: null,
          id: file.id,
          name: file.name,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          ...(expired
            ? {}
            : { uploadedAttachmentId: file.attachmentId, uploadEnvironmentId: environmentId }),
        });
      }
      if (restoredFiles.length) addComposerDraftFiles(composerDraftTarget, restoredFiles);
      const restoredImages = hydrateImagesFromPersisted(entry.attachments);
      if (restoredImages.length) addComposerDraftImages(composerDraftTarget, restoredImages);

      // Deliberately no model/provider restore: the stash exists to carry a
      // prompt across threads and providers, so whatever the composer has
      // selected right now stays selected.

      // Each cause gets its own sentence so "too large" is never blamed for a
      // file that actually failed to decode, or for one the composer simply
      // had no room to take back.
      const missingImageReasons: string[] = [];
      if (entry.droppedImageNames.length > 0) {
        missingImageReasons.push(
          `${entry.droppedImageNames.join(", ")} exceeded the stash size limit when this prompt was saved.`,
        );
      }
      if (entry.unreadableImageNames && entry.unreadableImageNames.length > 0) {
        missingImageReasons.push(
          `${entry.unreadableImageNames.join(", ")} could not be read when this prompt was saved.`,
        );
      }
      if (restoredImages.length < entry.attachments.length)
        missingImageReasons.push("Some saved images could not be decoded.");
      if (expiredFileNames.length > 0) {
        missingImageReasons.push(
          `${expiredFileNames.join(", ")}: stashed files are kept for 24 hours and this upload expired. Attach the file again.`,
        );
      }
      if (missingImageReasons.length > 0) {
        toastManager.add({
          type: "warning",
          title: "Some attachments were not restored",
          description: missingImageReasons.join(" "),
        });
      }

      // Only yank the caret to the end when text was actually inserted;
      // restoring images alone should leave the user where they were typing.
      if (promptChanged) {
        window.requestAnimationFrame(() => {
          composerEditorRef.current?.focusAtEnd();
        });
      }
    },
    [
      composerDraftTarget,
      composerEditorRef,
      environmentId,
      promptRef,
      setComposerCursor,
      setComposerTrigger,
      takeStashEntry,
    ],
  );

  const deleteStashEntry = useCallback(
    (entry: PromptStashEntry) => {
      const { entry: removed, durable } = takeStashEntry(entry.id);
      if (!stashQueue.some((candidate) => candidate.id !== entry.id)) {
        setIsStashMenuOpen(false);
      }
      if (durable && removed) {
        for (const file of removed.files ?? []) {
          releasePersistedAttachmentUpload({
            id: file.id,
            environmentId: file.environmentId,
            attachmentId: file.attachmentId,
          });
        }
      }
      if (!durable) {
        toastManager.add({
          type: "warning",
          title: "Stash entry may come back",
          description:
            "Browser storage rejected the delete, so this prompt could reappear after a reload.",
          data: { hideCopyButton: true },
        });
      }
    },
    [stashQueue, takeStashEntry],
  );

  const stashCurrentPrompt = useCallback(async () => {
    // Terminal-context placeholders reference live sessions the stash can't
    // round-trip, so they are stripped from the stashed prompt.
    if (activeThreadId && pendingImageCompressionsRef.current.has(activeThreadId)) {
      toastManager.add({
        type: "warning",
        title: "Wait for images to finish processing before stashing",
      });
      return;
    }
    const { getComposerDraft, clearComposerContent } = useComposerDraftStore.getState();
    const draft = getComposerDraft(composerDraftTarget);
    const prompt = stripInlineTerminalContextPlaceholders(
      draft?.prompt ?? promptRef.current,
    ).trim();
    const images = draft?.images ?? [];
    const files = draft?.files ?? [];
    if (prompt.length === 0 && images.length === 0 && files.length === 0) {
      setIsStashMenuOpen((open) => !open);
      return;
    }
    const stashedFiles: PersistedComposerFileAttachment[] = [];
    for (const file of files) {
      if (composerFileNeedsReattach(file)) {
        toastManager.add({
          type: "error",
          title: "Attach dropped files again or remove them before stashing",
        });
        return;
      }
      const upload = readAttachmentUpload(file.id);
      if (upload?.status !== "ready" || upload.environmentId !== environmentId) {
        toastManager.add({
          type: "error",
          title: "Wait for file uploads before stashing this prompt",
        });
        return;
      }
      stashedFiles.push({
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        attachmentId: upload.attachmentId,
        environmentId,
      });
    }
    // A repeat ⌘S on the *same* still-unencoded snapshot would stash it
    // twice. Guard on the snapshot itself rather than a bare boolean: once
    // the composer has been cleared the user can type something genuinely
    // new (or switch threads) while encoding continues, and that deserves its
    // own entry.
    const snapshotKey = `${composerTargetKey(composerDraftTarget)}\u0000${prompt}\u0000${images
      .map((image) => `image:${image.id}`)
      .concat(files.map((file) => `file:${file.id}`))
      .join(",")}`;
    if (stashInFlightRef.current.has(snapshotKey)) return;
    stashInFlightRef.current.add(snapshotKey);

    const stashTarget = composerDraftTarget;
    const entryId = randomUUID();
    try {
      // Persist the text-only entry *first*, then clear. Ordering matters in
      // both directions: writing before clearing means a crash or closed tab
      // mid-encode still leaves the prompt recoverable, while clearing before
      // the async image work means edits typed during encoding are not wiped.
      // Images are appended to the stored entry as they finish encoding.
      const { evicted, written, durable } = stashEntryToQueue({
        id: entryId,
        createdAt: new Date().toISOString(),
        prompt,
        attachments: [],
        ...(stashedFiles.length > 0 ? { files: stashedFiles } : {}),
        droppedImageNames: [],
        unreadableImageNames: [],
        pendingImageCount: images.length,
      });

      // Clearing the composer is only safe once the write actually landed.
      // If it was rejected (quota) the store has already rolled itself back,
      // so leave the composer untouched rather than making it the second
      // casualty of a reload.
      if (!written) {
        toastManager.add({
          type: "error",
          title: "Could not stash this prompt",
          description:
            "Browser storage rejected the write, so the composer was left as-is. Free up site data and try again.",
          data: { hideCopyButton: true },
        });
        return;
      }
      // Written but only into the in-memory fallback (localStorage blocked):
      // the entry is visible and restorable this session, so proceed with the
      // clear, but say it won't survive a reload.
      if (!durable) {
        toastManager.add({
          type: "warning",
          title: "Stashed prompt will not survive a reload",
          description:
            "Browser storage is unavailable, so this stash is kept in memory only for this session.",
          data: { hideCopyButton: true },
        });
      }

      // Terminal and preview context stays behind because the stash cannot restore it.
      promptRef.current = "";
      clearComposerContent(stashTarget, { keepContexts: true });
      for (const image of images) {
        releaseAttachmentUpload(image.id);
      }
      setComposerCursor(0);
      setComposerTrigger(null);
      pulseStashBadge();

      if (evicted) {
        for (const file of evicted.files ?? []) {
          releasePersistedAttachmentUpload({
            id: file.id,
            environmentId: file.environmentId,
            attachmentId: file.attachmentId,
          });
        }
        toastManager.add({
          type: "warning",
          title: "Oldest stashed prompt discarded",
          description: `The stash holds ${MAX_STASH_ENTRIES} prompts. The oldest was removed to make room.`,
          data: { hideCopyButton: true },
        });
      }

      // Images are re-encoded for the stash rather than stored verbatim: the
      // composer allows up to 10MB per image, but localStorage gives the whole
      // origin ~5MB. Only the stashed copy shrinks; the live attachment (and
      // anything sent without stashing) keeps the original file.
      const candidateAttachments: PersistedComposerImageAttachment[] = [];
      const oversizedImageNames: string[] = [];
      const unreadableImageNames: string[] = [];
      for (const image of images) {
        const result = await compressImageForStash(image.file);
        if (!result.ok) {
          // "too large" and "could not be read" are distinct outcomes; the
          // menu and restore toast report them separately.
          (result.reason === "too-large" ? oversizedImageNames : unreadableImageNames).push(
            image.name,
          );
          continue;
        }
        candidateAttachments.push({
          id: image.id,
          name: image.name,
          mimeType: result.image.mimeType,
          sizeBytes: result.image.sizeBytes,
          dataUrl: result.image.dataUrl,
        });
      }
      const { kept, droppedNames } = partitionStashAttachments(candidateAttachments);

      const { attached, durable: imagesDurable } = finalizeStashEntryImages(entryId, {
        attachments: kept,
        droppedImageNames: [...oversizedImageNames, ...droppedNames],
        unreadableImageNames,
      });
      if (attached) {
        // The second phase can be rejected on its own: the text-only entry
        // fit, but adding image payloads pushed past the quota. Disk would
        // then still hold the phase-one entry with pendingImageCount set,
        // which reads as an orphan after reload — so say so now. Gated on the
        // entry write having been durable: on the in-memory fallback nothing
        // is ever durable, and the session-only warning already covered it.
        if (!imagesDurable && durable && images.length > 0) {
          toastManager.add({
            type: "warning",
            title: "Stashed images were not saved",
            description:
              "The prompt was stashed, but browser storage rejected its images. They will be missing if you reload.",
            data: { hideCopyButton: true },
          });
        }
      } else if (kept.length > 0) {
        // The entry was restored or deleted before its images finished
        // encoding, so they have nowhere to land. Say so rather than letting
        // them evaporate.
        toastManager.add({
          type: "warning",
          title: "Stashed images did not attach",
          description: `That prompt was restored or deleted before ${kept.length} image${kept.length === 1 ? "" : "s"} finished saving. Re-attach ${kept.length === 1 ? "it" : "them"} if you still need ${kept.length === 1 ? "it" : "them"}.`,
          data: { hideCopyButton: true },
        });
      }
    } finally {
      // Must clear on every path: a throw that left this set would wedge this
      // snapshot's ⌘S until the composer remounts.
      stashInFlightRef.current.delete(snapshotKey);
    }
  }, [
    activeThreadId,
    pendingImageCompressionsRef,
    setComposerCursor,
    setComposerTrigger,
    composerDraftTarget,
    environmentId,
    finalizeStashEntryImages,
    promptRef,
    pulseStashBadge,
    stashEntryToQueue,
  ]);

  const toggleStashMenu = useCallback(() => {
    if (isComposerCollapsedMobile) {
      expandMobileComposer();
      setIsStashMenuOpen(true);
      return;
    }
    setIsStashMenuOpen((open) => !open);
  }, [expandMobileComposer, isComposerCollapsedMobile]);

  // Typing closes the menu. Skip the update when it is already closed: this runs
  // on every keystroke, and React counts even a no-op update as pending work.
  const closeOpenStashMenu = useEffectEvent(() => {
    if (isStashMenuOpen) setIsStashMenuOpen(false);
  });
  useEffect(() => {
    closeOpenStashMenu();
  }, [targetKey, blocked, prompt, composerMenuOpen]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isCommandPaletteOpen()) return;
      const command = resolveShortcutCommand(event, keybindings, {
        context: {
          terminalFocus: getTerminalFocusOwner() !== null,
          terminalOpen,
          modelPickerOpen: isComposerModelPickerOpen,
        },
      });
      if (command !== "composer.stash") return;
      event.preventDefault();
      event.stopPropagation();
      if (!blocked && !event.repeat) void stashCurrentPrompt();
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [blocked, isComposerModelPickerOpen, keybindings, terminalOpen, stashCurrentPrompt]);
  return {
    isStashMenuOpen,
    setIsStashMenuOpen,
    stashPulse,
    stashQueue,
    toggleStashMenu,
    restoreStashEntry,
    deleteStashEntry,
  };
}
