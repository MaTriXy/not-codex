import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS, RunId } from "@notcodex/contracts";
import { expect, it } from "vite-plus/test";
import { waitingRunEdit } from "./waitingRunEdit.ts";

const file = {
  type: "image" as const,
  id: "thread_file",
  name: "kept.png",
  mimeType: "image/png",
  sizeBytes: 2,
};
const draft = { runId: RunId.make("queued"), text: "revised" };

it("keeps existing files implicit for text edits and requires explicit support for any change", () => {
  expect(waitingRunEdit(draft, [file], false)).toEqual(draft);
  expect(waitingRunEdit({ ...draft, attachments: [] }, [file], false)).toBeNull();
  expect(waitingRunEdit({ ...draft, attachments: [] }, [file], true)).toEqual({
    ...draft,
    attachments: [],
  });
  const blank = { ...draft, text: "" };
  expect(waitingRunEdit(blank, [file], false)).toBeNull();
  expect(waitingRunEdit(blank, [file], true)).toEqual({ ...blank, attachments: [file] });
  expect(waitingRunEdit({ ...blank, attachments: [] }, [file], true)).toBeNull();
});

it("accepts mixed mobile edits and blocks duplicate or excess references", () => {
  const inline = {
    type: "image" as const,
    name: file.name,
    mimeType: file.mimeType,
    sizeBytes: 2,
    dataUrl: "data:image/png;base64,YWI=",
  };
  const mobile = { ...draft, attachments: [file, inline] };
  expect(waitingRunEdit(mobile, [file], true)).toEqual(mobile);
  expect(waitingRunEdit({ ...draft, attachments: [file, file] }, [file], true)).toBeNull();
  expect(
    waitingRunEdit(
      {
        ...draft,
        attachments: Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS + 1 }, () => inline),
      },
      [],
      true,
    ),
  ).toBeNull();
});
