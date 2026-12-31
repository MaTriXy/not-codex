// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-timers, effecttsgo/global-fetch -- runs in the bare check container, without packages
// Opens a packaged desktop app with an empty home, waits for the first screen and saves a picture.
// It has no dependencies, so the check container needs only Node. Later start checks with a filled
// home are in scripts/smoke-desktop-app.ts.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";

const START_LIMIT_MS = 90_000;

const { values, positionals } = NodeUtil.parseArgs({
  allowPositionals: true,
  options: {
    home: { type: "string" },
    screenshot: { type: "string" },
    expect: { type: "string" },
  },
});
const [executable, ...args] = positionals;
if (!executable || !values.home || !values.screenshot || !values.expect) {
  throw new Error(
    "Usage: first-screen.ts --home <empty dir> --screenshot <file.png> --expect <text> -- <app> [args]",
  );
}
const home = NodePath.resolve(values.home);
const expected = values.expect;
NodeFS.mkdirSync(home, { recursive: true });

/** Runs one DevTools command on its own connection. */
async function devTools(url: string, method: string, params: object): Promise<any> {
  const socket = new WebSocket(url);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} gave no answer.`)), 15_000);
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }));
      socket.onerror = () => reject(new Error(`${method} lost its connection.`));
      socket.onmessage = ({ data }) => {
        const message = JSON.parse(String(data));
        if (message.id !== 1) return;
        clearTimeout(timer);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      };
    });
  } finally {
    socket.close();
  }
}

const child = NodeChildProcess.spawn(
  executable,
  // A container has no user namespaces for the Chromium sandbox.
  [...args, "--no-sandbox", "--remote-debugging-port=0"],
  {
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH,
      DISPLAY: process.env.DISPLAY,
      XAUTHORITY: process.env.XAUTHORITY,
      DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
      LANG: "C.UTF-8",
      HOME: home,
      NOT_CODEX_HOME: NodePath.join(home, ".notcodex"),
      NOT_CODEX_DISABLE_AUTO_UPDATE: "true",
      DO_NOT_TRACK: "1",
    },
  },
);
const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
let output = "";
const collect = (chunk: Buffer) => {
  output += chunk.toString();
};
child.stdout.on("data", collect);
child.stderr.on("data", collect);

const deadline = Date.now() + START_LIMIT_MS;
let text = "";
let pageUrl: string | undefined;
try {
  while (!text.includes(expected)) {
    if (child.exitCode !== null) throw new Error(`The app stopped with code ${child.exitCode}.`);
    if (Date.now() > deadline) throw new Error(`"${expected}" did not appear.`);
    await NodeTimersPromises.setTimeout(500);
    const port = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(output)?.[1];
    if (!port) continue;
    try {
      const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {
        type: string;
        webSocketDebuggerUrl: string;
      }[];
      pageUrl = targets.find(({ type }) => type === "page")?.webSocketDebuggerUrl;
      if (!pageUrl) continue;
      const { result } = await devTools(pageUrl, "Runtime.evaluate", {
        expression: "document.body?.innerText ?? ''",
      });
      text = String(result.value);
    } catch {
      // The window can reload while it starts. The deadline above ends the wait.
    }
  }
  // Let entry animations finish, so that the picture shows the page as people see it.
  await NodeTimersPromises.setTimeout(1_500);
  console.log(`The first screen shows "${expected}".`);
} catch (error) {
  console.error(output);
  console.error(`First screen check failed: ${error instanceof Error ? error.message : error}`);
  console.error(`The window shows: ${text || "(nothing)"}`);
  process.exitCode = 1;
} finally {
  if (pageUrl) {
    try {
      const { data } = await devTools(pageUrl, "Page.captureScreenshot", { format: "png" });
      NodeFS.mkdirSync(NodePath.dirname(NodePath.resolve(values.screenshot)), { recursive: true });
      NodeFS.writeFileSync(values.screenshot, Buffer.from(data, "base64"));
    } catch (error) {
      console.error("Could not save the picture.", error);
      process.exitCode = 1;
    }
  }
  // The app stops its own server and helpers. The group signal ends what is left of them.
  child.kill("SIGTERM");
  await Promise.race([exited, NodeTimersPromises.setTimeout(10_000)]);
  try {
    process.kill(-child.pid!, "SIGKILL");
  } catch {
    // The group is already gone.
  }
}
