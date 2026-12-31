import { useNavigate } from "@tanstack/react-router";
import { DownloadIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useEnvironments } from "~/state/environments";
import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import {
  createShownProviderUpdateNotices,
  useProviderUpdateDismissals,
} from "../providerUpdateDismissal";
import { ProviderUpdateEnvironmentRows } from "./ProviderUpdateEnvironmentRows";
import { useLocalEnvironmentUpdateGroups } from "./ProviderUpdateLaunchNotification.environments";
import {
  collectProviderUpdateCandidates,
  environmentGroupsWithUpdates,
  getProviderUpdateInitialToastView,
  localEnvironmentUpdateKeys,
  localEnvironmentUpdateNotificationKey,
  withoutHiddenUpdates,
} from "./ProviderUpdateLaunchNotification.logic";
import { ProviderUpdatePrimaryNotification } from "./ProviderUpdatePrimaryNotification";
import { ProviderUpdateLaterHint, providerUpdateNoticeActions } from "./providerUpdateNotice";
import { stackedThreadToast, toastManager } from "./ui/toast";

/**
 * True when a desktop-local secondary backend (the parallel WSL backend) is
 * present alongside the primary. Local secondaries connect over loopback with a
 * `local:<backendInstanceId>` bearer connection id; everything else (SSH, relay,
 * remote) is ignored. Gating on this keeps non-WSL users on the unchanged
 * single-prompt flow.
 */
function useHasLocalSecondaryEnvironment(): boolean {
  const { environments } = useEnvironments();
  return useMemo(
    () =>
      environments.some((environment) => isDesktopLocalConnectionTarget(environment.entry.target)),
    [environments],
  );
}

/**
 * The provider update popover. With a WSL backend present it splits the update
 * trigger per environment; without one (the common case) it falls back to the
 * single-prompt flow so non-WSL users see no change.
 */
export function ProviderUpdateLaunchNotification() {
  const hasLocalSecondary = useHasLocalSecondaryEnvironment();

  return hasLocalSecondary ? (
    <ProviderUpdateEnvironmentsNotification />
  ) : (
    <ProviderUpdatePrimaryNotification />
  );
}

const shownNotices = createShownProviderUpdateNotices();
type ProviderUpdateToastId = ReturnType<typeof toastManager.add>;

// While a local backend (e.g. WSL) is still connecting, defer the popover so it
// reflects every environment. Cap the wait so a stuck or failed backend can't
// suppress the primary's updates indefinitely.
const SETTLING_GRACE_MS = 30_000;

function ProviderUpdateEnvironmentsNotification() {
  const navigate = useNavigate();
  const { groups: allGroups, isAnySettling } = useLocalEnvironmentUpdateGroups();
  const { hiddenUpdateKeys, putOffUpdates, skipUpdates } = useProviderUpdateDismissals();
  const groups = useMemo(
    () => withoutHiddenUpdates(allGroups, hiddenUpdateKeys),
    [allGroups, hiddenUpdateKeys],
  );

  const activeToastRef = useRef<{
    readonly toastId: ProviderUpdateToastId;
    readonly key: string;
  } | null>(null);
  const liveUpdatesRef = useRef<{
    readonly notificationKey: string | null;
    readonly updateKeys: ReadonlyArray<string>;
  }>({ notificationKey: null, updateKeys: [] });
  // Whether the user has triggered an update from the current toast. Until they
  // do, the prompt is replaced when the available updates change; afterward it
  // is kept so in-progress rows are not torn down.
  const hasInteractedRef = useRef(false);

  // Close our prompt if this flow unmounts (e.g. the WSL backend is disabled
  // and we fall back to the single-prompt flow).
  useEffect(() => {
    return () => {
      const active = activeToastRef.current;
      if (active !== null) {
        activeToastRef.current = null;
        if (!hasInteractedRef.current) {
          shownNotices.forget(active.key);
        }
        toastManager.close(active.toastId);
      }
    };
  }, []);

  const updateGroups = useMemo(() => environmentGroupsWithUpdates(groups), [groups]);
  const notificationKey = useMemo(() => localEnvironmentUpdateNotificationKey(groups), [groups]);
  useEffect(() => {
    liveUpdatesRef.current = { notificationKey, updateKeys: localEnvironmentUpdateKeys(groups) };
  }, [groups, notificationKey]);

  // Title summarizes the distinct providers on offer across all environments;
  // the per-environment detail lives in the popover body.
  const candidateUnion = useMemo(
    () => collectProviderUpdateCandidates(updateGroups.flatMap((group) => group.candidates)),
    [updateGroups],
  );

  // Defer while any local backend is still connecting, up to the grace period.
  const [settleGraceElapsed, setSettleGraceElapsed] = useState(false);
  useEffect(() => {
    if (!isAnySettling) {
      setSettleGraceElapsed(false);
      return;
    }
    const timer = setTimeout(() => setSettleGraceElapsed(true), SETTLING_GRACE_MS);
    return () => clearTimeout(timer);
  }, [isAnySettling]);
  const isGated = isAnySettling && !settleGraceElapsed;

  const openProviderSettings = useCallback(() => {
    const active = activeToastRef.current;
    if (active !== null) {
      activeToastRef.current = null;
      toastManager.close(active.toastId);
    }
    void navigate({ to: "/settings/providers" });
  }, [navigate]);

  useEffect(() => {
    // Whether a fresh prompt can actually be shown for the current update set.
    const canShowPrompt =
      notificationKey !== null && !isGated && shownNotices.canShow(notificationKey);

    // Close a prompt the user hasn't acted on yet when the available updates
    // change: when they clear entirely (key null) so the toast doesn't linger,
    // and when a fresh set is ready to replace it. Keep it only while a backend
    // is re-settling (updates still exist, just gated) — and once an update is
    // in progress, so its rows survive.
    const active = activeToastRef.current;
    if (
      active &&
      active.key !== notificationKey &&
      !hasInteractedRef.current &&
      (notificationKey === null || !isGated)
    ) {
      activeToastRef.current = null;
      shownNotices.forget(active.key);
      toastManager.close(active.toastId);
    }

    if (!notificationKey || !canShowPrompt || activeToastRef.current !== null) {
      return;
    }

    shownNotices.markShown(notificationKey);
    hasInteractedRef.current = false;

    // Both choices act on the updates still on offer at close time, so the
    // popover does not return for updates the user just declined. Closing the
    // popover in code clears `activeToastRef` first, so it never counts as Later.
    const putOff = () => {
      const active = activeToastRef.current;
      if (active?.toastId !== toastId) {
        return;
      }
      activeToastRef.current = null;
      const live = liveUpdatesRef.current;
      if (live.notificationKey === null) {
        return;
      }
      const until = putOffUpdates(live.updateKeys);
      shownNotices.hideUntil(active.key, until);
      shownNotices.hideUntil(live.notificationKey, until);
    };
    const skip = () => {
      if (activeToastRef.current?.toastId !== toastId) {
        return;
      }
      activeToastRef.current = null;
      skipUpdates(liveUpdatesRef.current.updateKeys);
      toastManager.close(toastId);
    };
    const noticeActions = providerUpdateNoticeActions({
      updateCount: localEnvironmentUpdateKeys(groups).length,
      onLater: () => toastManager.close(toastId),
      onSkip: skip,
    });

    const toastId: ProviderUpdateToastId = toastManager.add({
      ...stackedThreadToast({
        type: "warning",
        title: getProviderUpdateInitialToastView({
          updateProviders: candidateUnion,
          oneClickProviders: candidateUnion,
        }).title,
        description: (
          <>
            <ProviderUpdateEnvironmentRows
              hiddenUpdateKeys={hiddenUpdateKeys}
              onInteract={() => {
                hasInteractedRef.current = true;
              }}
            />
            <ProviderUpdateLaterHint />
          </>
        ),
        timeout: 0,
        actionProps: {
          children: "Settings",
          onClick: openProviderSettings,
        },
        actionVariant: "outline",
        data: {
          hideCopyButton: true,
          leadingIcon: <DownloadIcon aria-hidden="true" className="size-4 text-success" />,
          ...noticeActions,
        },
      }),
      // Runs for the close button, a swipe and "Later" alike.
      onClose: putOff,
    });
    activeToastRef.current = { toastId, key: notificationKey };
  }, [
    notificationKey,
    isGated,
    candidateUnion,
    groups,
    hiddenUpdateKeys,
    putOffUpdates,
    skipUpdates,
    openProviderSettings,
  ]);

  return null;
}
