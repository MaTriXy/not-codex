import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { HttpServerRequest, HttpRouter, HttpServerResponse } from "effect/unstable/http";
import { relayFor } from "./McpProviderSession.ts";
import { McpSessionRegistry } from "./McpSessionRegistry.ts";

const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
class RequestTooLarge {
  readonly _tag = "RequestTooLarge";
}

/** Reads at most `MAX_REQUEST_BYTES`, whatever Content-Length claims. */
const readBounded = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.suspend(() => {
    const chunks: Array<Uint8Array> = [];
    let size = 0;
    return request.stream.pipe(
      Stream.runForEach((chunk) =>
        Effect.suspend(() => {
          size += chunk.byteLength;
          if (size > MAX_REQUEST_BYTES) return Effect.fail(new RequestTooLarge());
          chunks.push(chunk);
          return Effect.void;
        }),
      ),
      Effect.map(() => {
        const body = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          body.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return body;
      }),
    );
  });

const missing = HttpServerResponse.empty({ status: 404 });
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const registry = yield* McpSessionRegistry;
    return HttpRouter.add(
      "*",
      "/mcp/up/*",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (request.headers.origin !== undefined) return HttpServerResponse.empty({ status: 403 });
        const url = HttpServerRequest.toURL(request);
        if (Option.isNone(url)) return HttpServerResponse.empty({ status: 400 });
        const id = url.value.pathname.slice("/mcp/up/".length);
        if (!/^~[0-9a-f]{64}$/.test(id)) return missing;
        const { method } = request;
        if (method !== "GET" && method !== "POST" && method !== "DELETE")
          return HttpServerResponse.empty({ status: 405, headers: { allow: "GET, POST, DELETE" } });
        const bearer = request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1] ?? "";
        const scope = yield* registry.resolve(bearer);
        if (!scope)
          return HttpServerResponse.empty({
            status: 401,
            headers: { "www-authenticate": "Bearer", "cache-control": "no-store" },
          });
        const relay = relayFor(scope);
        if (!relay?.active) return missing;
        let body: Uint8Array | undefined;
        if (method === "POST") {
          if (Number(request.headers["content-length"] ?? 0) > MAX_REQUEST_BYTES)
            return HttpServerResponse.empty({ status: 413 });
          const read = yield* readBounded(request).pipe(
            Effect.asSome,
            Effect.catchTags({ RequestTooLarge: () => Effect.succeedNone }),
          );
          if (Option.isNone(read)) return HttpServerResponse.empty({ status: 413 });
          body = read.value;
        }
        // A settings edit, replacement session or credential revocation can race the upload.
        const route = yield* relay.resolve(id);
        const current = yield* registry.resolve(bearer);
        if (!route || !current || relayFor(current) !== relay) return missing;
        return yield* route.handle(method, request.headers["mcp-session-id"], body);
      }).pipe(Effect.catch(() => Effect.succeed(HttpServerResponse.empty({ status: 400 })))),
    );
  }),
);
