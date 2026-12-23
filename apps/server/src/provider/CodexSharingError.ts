import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function unpack(value: unknown): unknown {
  if (typeof value === "string" && value.trimStart().startsWith("{")) {
    value = Option.getOrUndefined(decodeJson(value));
  }
  return typeof value === "object" && value !== null && "error" in value ? value.error : value;
}

// A CLI can report the same rejection in a request error, a notification or
// the final turn. Match explicit codes only. Keep the original diagnostic on
// the event so provider retries and error inspection still work.
export function codexSharingErrorMessage(message: string, details?: unknown): string {
  const parts = [unpack(message), unpack(details)];
  const codes = parts.map((part) =>
    typeof part === "object" && part !== null && "code" in part ? part.code : part,
  );
  if (!codes.includes("subscription_sharing_unsupported_capability")) return message;
  const text = [
    message,
    typeof details === "string" ? details : "",
    ...parts.map((part) =>
      typeof part === "object" &&
      part !== null &&
      "message" in part &&
      typeof part.message === "string"
        ? part.message
        : "",
    ),
  ].join(" ");
  if (text.includes("tool 'namespace'")) {
    return "ChatGPT sharing does not support this tool namespace. Use another provider for this request.";
  }
  if (text.includes("additional_tools")) {
    return "ChatGPT sharing does not support this input item. Use another provider for this request.";
  }
  if (text.includes("subscription sharing supports text, image, and file input.")) {
    return "ChatGPT sharing supports text, images, and files. Remove unsupported content or use another provider.";
  }
  return message;
}
