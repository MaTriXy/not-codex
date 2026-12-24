import { PeerLinkError, type PeerConnections } from "@notcodex/contracts";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";
import { PrimaryEnvironmentHttpClient } from "../../environments/primary/httpClient";
import { runPrimaryHttp } from "../../lib/runtime";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const isPeerLinkError = Schema.is(PeerLinkError);

function listConnections() {
  return runPrimaryHttp(
    PrimaryEnvironmentHttpClient.use((client) => client.auth.peerConnections({ headers: {} })),
  );
}

type Removal = { key: string; label: string; remove: () => Promise<string | null> };

export function LinkedEnvironments() {
  const [data, setData] = useState<PeerConnections | null>(null);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void listConnections()
      .then(
        (result) => {
          if (active) setData(result);
        },
        () => {
          if (active) setNotice("Could not load linked environments.");
        },
      )
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function refresh(action?: () => Promise<string | null>) {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const message = await action?.();
      setRemoval(null);
      setOpen(false);
      setNotice(message ?? null);
    } catch (cause) {
      const message = isPeerLinkError(cause)
        ? cause.message
        : "Could not update the environment link.";
      if (open) setError(message);
      else setNotice(message);
      setBusy(false);
      return;
    }
    try {
      setData(await listConnections());
    } catch {
      setNotice("Could not refresh linked environments. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function controls(action: Removal) {
    if (removal?.key !== action.key)
      return (
        <Button variant="outline" size="xs" disabled={busy} onClick={() => setRemoval(action)}>
          {action.label}
        </Button>
      );
    return (
      <div className="flex gap-2">
        <Button variant="outline" size="xs" disabled={busy} onClick={() => setRemoval(null)}>
          Cancel
        </Button>
        <Button size="xs" disabled={busy} onClick={() => void refresh(action.remove)}>
          Confirm {action.label.toLowerCase()}
        </Button>
      </div>
    );
  }
  return (
    <SettingsSection
      title="Linked environments"
      headerAction={
        <div className="flex gap-2">
          <Button variant="outline" size="xs" disabled={busy} onClick={() => void refresh()}>
            Refresh links
          </Button>
          <Button
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => {
              setRemoval(null);
              setError(null);
              setOpen(true);
            }}
          >
            Link environment
          </Button>
        </div>
      }
    >
      {notice ? (
        <p role="alert" className="px-4 py-3 text-sm">
          {notice}
        </p>
      ) : null}
      {!data?.links.length && !data?.clients.length ? (
        <SettingsRow
          title="Environment access"
          description={
            busy
              ? "Checking links…"
              : "Link another Not Codex server to let agents see its projects and providers."
          }
        />
      ) : null}
      {data?.links.map((link) => (
        <SettingsRow
          key={link.environmentId}
          title={link.label}
          description={
            <span className="break-all">
              {link.urls[0]} · {link.access} · {link.status}
            </span>
          }
          control={controls({
            key: link.environmentId,
            label: "Unlink",
            remove: async () => {
              const result = await runPrimaryHttp(
                PrimaryEnvironmentHttpClient.use((client) =>
                  client.auth.unlinkPeer({
                    headers: {},
                    payload: { environmentId: link.environmentId },
                  }),
                ),
              );
              return result.removed && !result.endedThere
                ? "Removed locally. Revoke this client on the other server to end its access."
                : null;
            },
          })}
        />
      ))}
      {data?.clients.map((client) => (
        <SettingsRow
          key={client.id}
          title={client.name}
          description={
            <span className="break-all">
              Incoming access · {client.access} · {client.id}
            </span>
          }
          control={controls({
            key: client.id,
            label: "Revoke",
            remove: async () => {
              await runPrimaryHttp(
                PrimaryEnvironmentHttpClient.use((api) =>
                  api.auth.revokePeer({ headers: {}, payload: { id: client.id } }),
                ),
              );
              return null;
            },
          })}
        />
      ))}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
      >
        <DialogPopup className="max-w-md">
          <form
            className="flex min-h-0 flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              if (busy) return;
              const values = new FormData(event.currentTarget);
              const url = String(values.get("url")).trim();
              const pairingCode = String(values.get("code")).trim();
              void refresh(async () => {
                await runPrimaryHttp(
                  PrimaryEnvironmentHttpClient.use((client) =>
                    client.auth.linkPeer({
                      headers: {},
                      payload: { url, pairingCode, access: "read-only" },
                    }),
                  ),
                );
                return null;
              });
            }}
          >
            <DialogHeader>
              <DialogTitle>Link environment</DialogTitle>
              <DialogDescription>
                Use a one-time code from the other Not Codex server. This gives agents read-only
                access to its project and provider lists. Linking again replaces the existing link.
              </DialogDescription>
            </DialogHeader>
            <DialogPanel className="space-y-4">
              <label className="block space-y-1 text-sm">
                Server URL
                <Input
                  name="url"
                  type="url"
                  placeholder="https://server.example"
                  required
                  autoComplete="off"
                  disabled={busy}
                />
              </label>
              <label className="block space-y-1 text-sm">
                Pairing code
                <Input name="code" type="password" required autoComplete="off" disabled={busy} />
              </label>
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {busy ? "Linking…" : "Link server"}
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </SettingsSection>
  );
}
