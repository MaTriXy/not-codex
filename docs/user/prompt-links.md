# Prompt links

A prompt link opens Not Codex with a prefilled draft—useful for sharing prompts or adding one-click fixes in pull request comments.

Links **never** auto-send or change your permission mode, branch, or worktree. They only open a draft for you to review and send.

Not Codex runs no hosted web app, so the address of a link depends on where you copy it:

| You copy it in                                  | The link starts with                                    | It opens in                                                                 |
| ----------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------- |
| The desktop app                                 | `notcodex://`                                           | The desktop or mobile app on the device of the reader                       |
| A browser                                       | The address of that page, e.g. `http://localhost:3773/` | The same server. The reader needs access to it                              |
| A web app built with [your own address][hosted] | Your address, e.g. `https://app.example.com/`           | The app that the reader chooses on that page: desktop, mobile or in the tab |

GitHub and some other sites do not make a `notcodex://` link clickable. Paste it there as code, or use a web address.

[hosted]: ../upstream/hosted-services.md

## Create a link

- **From the composer**: Open the command palette and choose **Copy prompt link** (or **Copy prompt link with repo and model** in a project with a recognized source control host).
- **From a sent message**: Click **Copy prompt link**.
- **By hand** (URL-encode the prompt, e.g. with `encodeURIComponent`). For a web address, write `https://<your address>/new?…`:

```text
notcodex://new?prompt=Rate%20my%20swearing
notcodex://new?prompt=Fix%20the%20build&repo=owner/name&provider=codex&model=gpt-5.5
notcodex://new?pr=owner/name/123&prompt=Fix%20the%20failing%20check
```

| Parameter  | Description                                                       |
| ---------- | ----------------------------------------------------------------- |
| `prompt`   | Draft text (up to 8,000 characters). Required unless `pr` is set. |
| `repo`     | Repository: `owner/name` on GitHub, or a repository URL.          |
| `provider` | Provider ID (e.g. `codex`, `claude`).                             |
| `model`    | Model ID or name for that provider.                               |
| `pr`       | Pull request: `owner/name/123` on GitHub, or a pull request URL.  |

## How links open

A link to your own hosted web app asks whether to use the desktop/mobile app, the current browser, or the download page (**Remember my choice** skips this next time). If links always open the app, clear **Remember my choice** on that page to be asked again. Reloading the page or going back to it doesn't open the app a second time; use the button on the page.

- **No `repo`**: Opens a no-project draft on your last-used machine.
- **`repo`**: Opens in your most recent project for that repo (or offers **Clone** / **Use without project**).
- **`provider` / `model`**: Applied if configured; otherwise falls back to your default with a notice.
- **`pr`**: Opens the thread linked to that PR, or prepares a new worktree draft on the PR branch after you confirm checkout.
- **Thread prompt link** (`https://<your address>/<environment>/<thread>?prompt=…`): Prefills that thread's composer (asks before overwriting an existing draft).

`repo` and `pr` URLs work on any source control host Not Codex supports, such as GitLab or Bitbucket Cloud. Links to other hosts are refused, and a repository off GitHub is always shown with its host.

Not Codex strips invisible characters (such as zero-width and hidden tag characters) and warns you if a prompt contained them.

## Share a thread

**Copy thread** copies a link (`notcodex-thread://v2/<environment>/<thread>`). Paste it into any composer: it becomes a thread chip, and the agent can read that thread. With your own hosted web app, the link is a web address that also opens the thread. Only someone connected to the machine running that thread can view it.
