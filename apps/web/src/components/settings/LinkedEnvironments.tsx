import { PeerAccess, RuntimeMode, PeerLinkError, type PeerConnections } from "@notcodex/contracts";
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

const isPeerAccess = Schema.is(PeerAccess);
const isRuntimeMode = Schema.is(RuntimeMode);
const selectStyle = "h-9 w-full rounded-md border bg-background px-2 text-sm";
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
  const [approval, setApproval] = useState<PeerConnections["clients"][number] | null>(null);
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
      setApproval(null);
      setNotice(message ?? null);
    } catch (cause) {
      const message = isPeerLinkError(cause)
        ? cause.message
        : "Could not update the environment link.";
      if (open || approval) setError(message);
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
              {client.taskAccess
                ? `Task access · ${data.projects?.find((project) => project.projectId === client.taskProjectId)?.title ?? client.taskProjectId} · ${client.taskAccess}`
                : "Incoming access · Discovery only"}{" "}
              {client.historyEnabled ? "· Thread history shared " : ""}· {client.id}
              {removal?.key === "history-" + client.id && !client.historyEnabled && (
                <span className="mt-1 block">
                  Share past and future messages, attachment names, plans and activity summaries in
                  threads this client started. This includes later conversations on this server.
                </span>
              )}
            </span>
          }
          control={
            <div className="flex flex-wrap gap-2">
              {!client.taskProjectId &&
              client.access !== "read-only" &&
              !!data.projects?.length &&
              removal?.key !== client.id ? (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => {
                    setError(null);
                    setRemoval(null);
                    setApproval(client);
                  }}
                >
                  Allow tasks
                </Button>
              ) : null}
              {client.taskProjectId &&
                controls({
                  key: "history-" + client.id,
                  label: client.historyEnabled ? "Hide history" : "Share history",
                  remove: async () => {
                    const projectId = client.taskProjectId;
                    if (!projectId) return "Check the project grant.";
                    const updated = await runPrimaryHttp(
                      PrimaryEnvironmentHttpClient.use((api) =>
                        api.auth.setPeerHistory({
                          headers: {},
                          payload: {
                            id: client.id,
                            projectId,
                            enabled: !client.historyEnabled,
                          },
                        }),
                      ),
                    );
                    return updated ? null : "Check the client and project grant.";
                  },
                })}
              {controls({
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
            </div>
          }
        />
      ))}
      <Dialog
        open={!!approval}
        onOpenChange={(value) => {
          if (!value && !busy) setApproval(null);
        }}
      >
        <DialogPopup className="max-w-md">
          {approval ? (
            <form
              className="flex min-h-0 flex-col"
              onSubmit={(event) => {
                event.preventDefault();
                if (busy) return;
                const values = new FormData(event.currentTarget);
                const project = data?.projects?.find(
                  (item) => item.projectId === values.get("project"),
                );
                const access = values.get("access");
                if (!project || !isRuntimeMode(access)) return;
                void refresh(async () => {
                  const granted = await runPrimaryHttp(
                    PrimaryEnvironmentHttpClient.use((api) =>
                      api.auth.grantPeer({
                        headers: {},
                        payload: { id: approval.id, projectId: project.projectId, access },
                      }),
                    ),
                  );
                  return granted
                    ? null
                    : "Could not grant task access. Check the client and project.";
                });
              }}
            >
              <DialogHeader>
                <DialogTitle>Allow linked tasks</DialogTitle>
                <DialogDescription>
                  Allow {approval.name} to start tasks in one project and read their live replies
                  and results. Verify the client ID before granting access. Revoke the link to
                  remove access.
                </DialogDescription>
              </DialogHeader>
              <DialogPanel className="space-y-4">
                <p className="break-all text-xs text-muted-foreground">Client ID · {approval.id}</p>
                <label className="block space-y-1 text-sm">
                  Project
                  <select
                    required
                    name="project"
                    className={selectStyle}
                    defaultValue=""
                    disabled={busy}
                  >
                    <option value="" disabled>
                      Select a project
                    </option>
                    {data?.projects?.map((project) => (
                      <option key={project.projectId} value={project.projectId}>
                        {project.title} · {project.projectId}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1 text-sm">
                  Maximum task access
                  <select
                    name="access"
                    className={selectStyle}
                    defaultValue="approval-required"
                    disabled={busy}
                  >
                    {RuntimeMode.literals
                      .slice(0, PeerAccess.literals.indexOf(approval.access))
                      .map((mode) => (
                        <option key={mode} value={mode}>
                          {mode}
                        </option>
                      ))}
                  </select>
                </label>
                <p className="text-xs text-muted-foreground">
                  Full access can run commands without approval. A project selection sets the
                  starting folder. It does not restrict file access.
                </p>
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
                  onClick={() => setApproval(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={busy}>
                  Grant task access
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogPopup>
      </Dialog>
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
              const access = values.get("access");
              if (!isPeerAccess(access)) return;
              const url = String(values.get("url")).trim();
              const pairingCode = String(values.get("code")).trim();
              void refresh(async () => {
                await runPrimaryHttp(
                  PrimaryEnvironmentHttpClient.use((client) =>
                    client.auth.linkPeer({
                      headers: {},
                      payload: { url, pairingCode, access },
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
                Use a one-time code from the other Not Codex server. Agents can see its projects and
                providers. Its administrator must approve task access separately. Linking again
                replaces the existing link.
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
              <label className="block space-y-1 text-sm">
                Requested access
                <select
                  className={selectStyle}
                  name="access"
                  defaultValue="read-only"
                  disabled={busy}
                >
                  {PeerAccess.literals.map((mode) => (
                    <option key={mode} value={mode}>
                      {mode}
                    </option>
                  ))}
                </select>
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
