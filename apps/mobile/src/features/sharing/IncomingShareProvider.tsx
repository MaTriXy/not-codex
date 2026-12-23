import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@notcodex/contracts";
import { persistComposerAttachmentFile } from "../../lib/composerImages";
import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import {
  clearSharedPayloads,
  getResolvedSharedPayloadsAsync,
  getSharedPayloads,
  type ResolvedSharePayload,
  type SharePayload,
} from "expo-sharing";
import React, { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Alert, AppState, Platform } from "react-native";
import { CoalescingAsyncRerun } from "../../lib/coalescing-async-rerun";
import { uuidv4 } from "../../lib/uuid";

import {
  buildIncomingShareDraft,
  isShareFileUriUnderOwnedRoots,
  type IncomingShareDestination,
  type IncomingShareDraft,
} from "./incoming-share-model";
import { IncomingShareInbox } from "./incoming-share-inbox";
import { selectPendingIncomingShareId } from "./incoming-share-presentation";
import {
  loadIncomingShareDrafts,
  removeIncomingShareDraft,
  writeIncomingShareDraft,
} from "./incoming-share-storage";

type IncomingShareContextValue = {
  readonly pendingShare: IncomingShareDraft | null;
  readonly isLoading: boolean;
  readonly error: Error | null;
  readonly getShare: (shareId: string) => IncomingShareDraft | null;
  readonly reserveShare: (shareId: string, destination: IncomingShareDestination) => Promise<void>;
  readonly releaseShareReservation: (
    shareId: string,
    expectedDestination: IncomingShareDestination,
  ) => Promise<void>;
  readonly consumeShare: (shareId: string) => Promise<void>;
  readonly dismissShare: (shareId: string) => Promise<void>;
  readonly refresh: () => Promise<void>;
};

const IncomingShareContext = React.createContext<IncomingShareContextValue | null>(null);

function receiveSharingEnabled(): boolean {
  if (Platform.OS === "android") {
    return true;
  }
  if (Platform.OS !== "ios") {
    return false;
  }
  return Constants.expoConfig?.extra?.iosPersonalTeamBuild !== true;
}

async function resolvedPayloadsForImages(): Promise<ReadonlyArray<ResolvedSharePayload>> {
  // Resolution supplies the authoritative MIME type and an app-readable file
  // on Android. A transient failure must abort ingestion so the native payload
  // remains available for the provider's next refresh instead of being
  // misclassified as unsupported and acknowledged.
  return getResolvedSharedPayloadsAsync();
}

async function incomingShareReplayKeyForPayloads(
  payloads: ReadonlyArray<SharePayload>,
): Promise<string> {
  const fingerprint = JSON.stringify(
    payloads.map((payload) => ({
      shareType: payload.shareType,
      mimeType: payload.mimeType ?? null,
      value: payload.value,
    })),
  );
  const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, fingerprint);
  return `share-replay-${digest}`;
}

async function readBase64(uri: string): Promise<string> {
  const { File } = await import("expo-file-system");
  return new File(uri).base64();
}

async function readFileSize(uri: string): Promise<number | null> {
  const { File } = await import("expo-file-system");
  return new File(uri).size ?? null;
}

async function removeOwnedFile(uri: string): Promise<void> {
  if (!uri.startsWith("file:")) {
    return;
  }
  try {
    const { File, Paths } = await import("expo-file-system");
    // Only the native cache and share extension contain temporary inputs.
    // Saved attachments in Documents are released by the reference scan.
    const ownedRootUris = [
      Paths.cache.uri,
      ...Object.values(Paths.appleSharedContainers ?? {}).map((directory) => directory.uri),
    ];
    if (!isShareFileUriUnderOwnedRoots(uri, ownedRootUris)) {
      return;
    }
    const file = new File(uri);
    if (file.exists) {
      file.delete();
    }
  } catch (error) {
    console.warn("[incoming-share] could not remove temporary shared file", error);
  }
}

function isFileShare(payload: SharePayload) {
  return payload.shareType !== "text" && payload.shareType !== "url";
}
async function resolveImages(payloads: ReadonlyArray<SharePayload>) {
  // Resolving generic Android files can copy an unbounded stream. Use the
  // bounded reader for those URIs and retain image resolution for photo shares.
  return payloads.some((p) => p.shareType === "image") &&
    !payloads.some((p) => isFileShare(p) && p.shareType !== "image")
    ? resolvedPayloadsForImages()
    : [];
}

async function prepareReplayedImagePayloadCleanup(
  payloads: ReadonlyArray<SharePayload>,
): Promise<() => Promise<void>> {
  const uris = new Set<string>();
  for (const payload of payloads) {
    if (isFileShare(payload)) {
      uris.add(payload.value);
    }
  }
  if (uris.size === 0) {
    return async () => undefined;
  }
  const resolvedPayloads = await resolveImages(payloads);
  for (const payload of resolvedPayloads) {
    if (isFileShare(payload) && payload.contentUri) {
      uris.add(payload.contentUri);
    }
  }
  return async () => {
    await Promise.all([...uris].map(removeOwnedFile));
  };
}

// Keep one operation queue across provider remounts (including development
// Strict Mode remounts) so two app lifecycle notifications cannot ingest the
// same native handoff independently.
const incomingShareInbox = new IncomingShareInbox({
  loadDrafts: loadIncomingShareDrafts,
  writeDraft: writeIncomingShareDraft,
  removeDraft: removeIncomingShareDraft,
  getPayloads: getSharedPayloads,
  clearPayloads: clearSharedPayloads,
  buildDraft: async ({ payloads, id, createdAt }) => {
    const cleanupUris = new Set<string>();
    const copied = new Set<string>();
    const resolvedPayloads = await resolveImages(payloads);
    const draft = await buildIncomingShareDraft({
      payloads,
      resolvedPayloads,
      fileReader: {
        readBase64,
        readSize: readFileSize,
        persistFile: async (uri, name) => {
          const result = await persistComposerAttachmentFile(
            uri,
            name,
            PROVIDER_SEND_TURN_MAX_FILE_BYTES,
          );
          copied.add(result);
          return result;
        },
        removeOwnedFile: async (uri) => {
          if (copied.has(uri)) {
            const { removePersistedComposerAttachmentFile } =
              await import("../../lib/composerImages");
            await removePersistedComposerAttachmentFile(uri);
            return;
          }
          cleanupUris.add(uri);
        },
      },
      id,
      createdAt,
    });
    return {
      draft,
      cleanupUncommitted: async () => {
        const { releaseUnusedComposerAttachmentFiles } =
          await import("../../state/use-composer-drafts");
        await releaseUnusedComposerAttachmentFiles(draft.attachments);
      },
      cleanup: async () => {
        await Promise.all([...cleanupUris].map(removeOwnedFile));
      },
    };
  },
  prepareReplayedPayloadCleanup: prepareReplayedImagePayloadCleanup,
  replayKeyForPayloads: incomingShareReplayKeyForPayloads,
  nextShareId: () => `share-${uuidv4()}`,
  now: () => new Date().toISOString(),
  onClearError: (error) => {
    console.warn("[incoming-share] could not acknowledge native payload", error);
  },
  onCleanupError: (error) => {
    console.warn("[incoming-share] could not remove temporary shared file", error);
  },
});

export function IncomingShareProvider(props: React.PropsWithChildren) {
  const enabled = receiveSharingEnabled();
  const [drafts, setDrafts] = useState<ReadonlyArray<IncomingShareDraft>>([]);
  const [dismissedShareIds, setDismissedShareIds] = useState<ReadonlySet<string>>(() => new Set());
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const refreshCoordinatorRef = useRef(new CoalescingAsyncRerun());
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    return refreshCoordinatorRef.current.run(async () => {
      try {
        const snapshot = await incomingShareInbox.refresh({ ingestNative: enabled });
        if (mountedRef.current) {
          setDrafts(snapshot);
          setError(null);
        }
      } catch (cause) {
        const persisted = await incomingShareInbox
          .refresh({ ingestNative: false })
          .catch(() => null);
        if (mountedRef.current) {
          if (persisted) {
            setDrafts(persisted);
          }
          setError(cause instanceof Error ? cause : new Error("Could not import shared content."));
        }
      }
    });
  }, [enabled]);

  useEffect(() => {
    void refresh().finally(() => {
      if (mountedRef.current) {
        setIsLoading(false);
      }
    });
  }, [refresh]);

  const refreshOnAppActive = useEffectEvent(() => {
    void refresh();
  });

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        refreshOnAppActive();
      }
    });
    return () => subscription.remove();
  }, [enabled]);

  useEffect(() => {
    if (!error) {
      return;
    }
    Alert.alert("Could not import shared content", error.message, [
      { text: "Dismiss", style: "cancel", onPress: () => setError(null) },
      {
        text: "Retry",
        onPress: () => {
          setError(null);
          void refresh();
        },
      },
    ]);
  }, [error, refresh]);

  const consumeShare = useCallback(async (shareId: string) => {
    const snapshot = await incomingShareInbox.consume(shareId);
    if (mountedRef.current) {
      setDrafts(snapshot);
    }
  }, []);
  const reserveShare = useCallback(
    async (shareId: string, destination: IncomingShareDestination) => {
      const snapshot = await incomingShareInbox.reserve(shareId, destination);
      if (mountedRef.current) {
        setDrafts(snapshot);
      }
    },
    [],
  );
  const releaseShareReservation = useCallback(
    async (shareId: string, expectedDestination: IncomingShareDestination) => {
      const snapshot = await incomingShareInbox.releaseReservation(shareId, expectedDestination);
      if (mountedRef.current) {
        setDrafts(snapshot);
      }
    },
    [],
  );
  const getShare = useCallback(
    (shareId: string) => drafts.find((draft) => draft.id === shareId) ?? null,
    [drafts],
  );
  const dismissShare = useCallback(async (shareId: string) => {
    setDismissedShareIds((current) => {
      if (current.has(shareId)) {
        return current;
      }
      const next = new Set(current);
      next.add(shareId);
      return next;
    });
    try {
      const snapshot = await incomingShareInbox.discard(shareId);
      if (mountedRef.current) {
        setDrafts(snapshot);
        setDismissedShareIds((current) => {
          const next = new Set(current);
          next.delete(shareId);
          return next;
        });
      }
    } catch (cause) {
      if (mountedRef.current) {
        setDismissedShareIds((current) => {
          const next = new Set(current);
          next.delete(shareId);
          return next;
        });
        setError(
          cause instanceof Error
            ? cause
            : new Error("The dismissed shared content could not be removed."),
        );
      }
      throw cause;
    }
  }, []);
  const pendingShareId = selectPendingIncomingShareId(
    drafts.map((draft) => draft.id),
    dismissedShareIds,
  );
  const pendingShare = pendingShareId ? (getShare(pendingShareId) ?? null) : null;

  const value = useMemo<IncomingShareContextValue>(
    () => ({
      pendingShare,
      isLoading,
      error,
      getShare,
      releaseShareReservation,
      reserveShare,
      consumeShare,
      dismissShare,
      refresh,
    }),
    [
      consumeShare,
      dismissShare,
      error,
      getShare,
      isLoading,
      pendingShare,
      refresh,
      releaseShareReservation,
      reserveShare,
    ],
  );

  return (
    <IncomingShareContext.Provider value={value}>{props.children}</IncomingShareContext.Provider>
  );
}

export function useIncomingShare(): IncomingShareContextValue {
  const value = React.use(IncomingShareContext);
  if (value === null) {
    throw new Error("useIncomingShare must be used within IncomingShareProvider.");
  }
  return value;
}
