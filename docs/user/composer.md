# Composer attachments

You can paste or drag images into the web and desktop composer. Images that exceed the provider
attachment limit are safely resized before they are added.

HEIC and HEIF photos are converted to JPEG automatically. Conversion is bounded by source size and
decoded pixel count so unusually large or malformed files are rejected before they can exhaust the
browser tab.

## Files on web and desktop

Use **Attach files**, drag files into the composer, or paste them. A message can contain up
to eight attachments. A server that supports file uploads accepts PDFs, ZIPs and other
non-image files up to 50 MiB each. Images have a 10 MiB limit after conversion or resizing.
Older servers still accept inline images.

Uploads start while you compose. If an upload fails, retry it or remove the attachment.
The app also retries after reconnecting. An uploaded file can survive a reload. If its
pending copy expires or the upload never finished, attach the original file again.

The agent receives a path on the environment server for each attachment. Access depends on
its sandbox and approval settings. OpenCode can also read supported images, plain text
and PDFs directly. Select a sent file in the conversation to download it.
