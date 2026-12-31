import type {
  IntegrationDescriptor,
  IntegrationRequestError,
} from "@notcodex/contracts/integrations/base";
import type {
  OpenKrittConfigureInput,
  OpenKrittSettings,
  OpenKrittStatus,
} from "@notcodex/contracts/integrations/openKritt";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as IntegrationSecrets from "../IntegrationSecrets.ts";
import { OPEN_KRITT_PROTOCOL_COMPATIBILITY } from "./compatibility.ts";
import { asRequestError, failWith } from "./errors.ts";
import * as OpenKrittClient from "./OpenKrittClient.ts";
import * as OpenKrittScans from "./OpenKrittScans.ts";
import * as OpenKrittStore from "./OpenKrittStore.ts";
import {
  isOpenKrittLoopbackUrl,
  normalizeOpenKrittServerUrl,
  parseOpenKrittAllowedAddress,
} from "./url.ts";

/** The settings and the access token of Open Kritt, and the state of the connection. */
export class OpenKrittConfiguration extends Context.Service<
  OpenKrittConfiguration,
  {
    readonly status: Effect.Effect<OpenKrittStatus, IntegrationRequestError>;
    readonly configure: (
      input: OpenKrittConfigureInput,
    ) => Effect.Effect<OpenKrittStatus, IntegrationRequestError>;
    /** The status after a new request to Open Kritt. */
    readonly test: Effect.Effect<OpenKrittStatus, IntegrationRequestError>;
    readonly describe: Effect.Effect<IntegrationDescriptor>;
  }
>()("notcodex/integrations/openKritt/OpenKrittConfiguration") {}

const make = Effect.gen(function* () {
  const store = yield* OpenKrittStore.OpenKrittStore;
  const secrets = yield* IntegrationSecrets.IntegrationSecrets;
  const client = yield* OpenKrittClient.OpenKrittClient;
  const scans = yield* OpenKrittScans.OpenKrittScans;
  const { TOKEN_SECRET } = OpenKrittClient;

  const status = Effect.gen(function* () {
    const settings = yield* store.settings;
    const token = yield* secrets.get("open-kritt", TOKEN_SECRET);
    const contact = yield* client.contact;
    return {
      settings,
      tokenConfigured: Option.isSome(token),
      ...(settings.enabled ? contact : { ...contact, health: "disabled" as const, problem: null }),
      compatibleRelease: OPEN_KRITT_PROTOCOL_COMPATIBILITY.version.replace("open-kritt-v", ""),
    };
  }).pipe(asRequestError, Effect.withSpan("OpenKrittConfiguration.status"));

  const check = client.connection.pipe(
    Effect.flatMap(client.checkHealth),
    // The status tells the person what is wrong.
    Effect.ignore,
  );

  const checked = Effect.fnUntraced(function* (
    settings: OpenKrittSettings,
    acknowledged: boolean,
    hasToken: boolean,
  ) {
    const invalid = (reason: string) => failWith("invalid-config", reason);
    if (settings.serverUrl === "") {
      if (settings.enabled) return yield* invalid("Enter the address of Open Kritt.");
      return settings;
    }
    const serverUrl = yield* Effect.try({
      try: () => normalizeOpenKrittServerUrl(settings.serverUrl),
      catch: (cause) =>
        failWith(
          "invalid-config",
          "The address must start with https://, or with http:// for this computer. It cannot have a user name, a password, a query or a fragment.",
          cause,
        ),
    });
    if (settings.enabled && !isOpenKrittLoopbackUrl(serverUrl) && !acknowledged) {
      return yield* invalid(
        "This server is not on this computer. Confirm that you want to use it.",
      );
    }
    for (const address of settings.allowedPrivateAddresses) {
      yield* Effect.try({
        try: () => parseOpenKrittAllowedAddress(address),
        catch: (cause) =>
          failWith(
            "invalid-config",
            `${address} is not a private address that can be allowed.`,
            cause,
          ),
      });
    }
    if (settings.enabled && settings.authMode === "bearer" && !hasToken) {
      return yield* invalid("Enter the access token of Open Kritt.");
    }
    return { ...settings, serverUrl };
  });

  return OpenKrittConfiguration.of({
    status,
    test: client.connection.pipe(
      Effect.andThen(check),
      Effect.andThen(status),
      Effect.withSpan("OpenKrittConfiguration.test"),
    ),
    configure: Effect.fn("OpenKrittConfiguration.configure")(
      function* (input) {
        const current = yield* store.settings;
        const oldToken = yield* secrets.get("open-kritt", TOKEN_SECRET);
        const { token } = input;
        const merged = { ...current, ...input.settings };
        const next = yield* checked(
          merged,
          input.acknowledgeRemoteServer === true ||
            // The person confirmed this server before.
            (current.enabled && merged.serverUrl === current.serverUrl),
          token === undefined ? Option.isSome(oldToken) : token !== "",
        );
        const moved = next.serverUrl !== current.serverUrl;
        // A token belongs to one server. Another server must never get it.
        const dropToken = moved && token === undefined && Option.isSome(oldToken);
        if (dropToken && next.enabled && next.authMode === "bearer") {
          return yield* failWith("invalid-config", "Enter the access token of the new server.");
        }
        if (moved && (yield* scans.hasActive)) {
          if ((yield* client.contact).health === "healthy") {
            return yield* failWith("busy", "Stop the active scans before you change the address.");
          }
          // Nobody can stop these scans here, because their server does not answer.
          yield* scans.abandon;
        }
        if (next.snapshotRoot !== current.snapshotRoot && (yield* store.snapshots).length > 0) {
          return yield* failWith(
            "busy",
            "A snapshot is still in use. Change the folder after its scan ends, or in one hour.",
          );
        }
        yield* Effect.gen(function* () {
          if (dropToken || token === "") yield* secrets.remove("open-kritt", TOKEN_SECRET);
          else if (token !== undefined) yield* secrets.set("open-kritt", TOKEN_SECRET, token);
          yield* store.saveSettings(next).pipe(
            Effect.tapError(() =>
              Option.match(oldToken, {
                onNone: () => secrets.remove("open-kritt", TOKEN_SECRET),
                onSome: (value) => secrets.set("open-kritt", TOKEN_SECRET, value),
              }).pipe(Effect.ignore),
            ),
          );
        }).pipe(Effect.uninterruptible);
        yield* client.resetContact;
        if (next.enabled) yield* check;
        yield* scans.wake;
        return yield* status;
      },
      (effect) => store.exclusive(effect),
      asRequestError,
    ),
    describe: status.pipe(
      Effect.map(({ health, problem }): IntegrationDescriptor => {
        const state = (
          {
            disabled: "disabled",
            connecting: "connecting",
            healthy: "ready",
            unreachable: "error",
            unauthorized: "error",
            "protocol-error": "error",
          } as const
        )[health];
        return { id: "open-kritt", state, version: null, detail: problem };
      }),
      Effect.orElseSucceed((): IntegrationDescriptor => ({
        id: "open-kritt",
        state: "error",
        version: null,
        detail: "The settings of Open Kritt could not be read.",
      })),
    ),
  });
});

export const layer = Layer.effect(OpenKrittConfiguration, make);
