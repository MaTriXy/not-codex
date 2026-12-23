# Organizing threads

Pin a thread from its context menu to keep it in the pinned section above your active work.
On web and desktop, press `mod+shift+p` to pin or unpin the open thread.
Pinned threads are shown independently of their project, including when you connect to more than
one environment.

On web and desktop, enable **Settings → General → Unpin confirmation** to ask before
removing a pin from the sidebar, the thread menu or the keyboard shortcut. The setting
is off by default.

When you return a settled thread to the active list in the web or desktop sidebar, it appears at the top. Other threads keep their positions.

Right-click a pull request link in a thread and choose **Link to thread** to show that pull request
in the sidebar. The thread settles when the linked pull request merges if automatic settlement is
enabled. Right-click the same link and choose **Unlink from thread** to remove it.

On web and desktop, drag a pinned thread to change its position. On mobile, open the thread's menu
and choose **Move up** or **Move down**. The order is stored by the server and appears on your
other connected devices.

If reordering is unavailable for one environment, update the Not Codex server running in that
environment. Older servers can still pin and unpin threads, but do not understand synced ordering;
their pinned threads keep the default newest-first order below the ones you have arranged.

To generate a fresh title from the conversation on web or mobile, open a thread's context menu and
choose **Regenerate title**. While Not Codex is generating it, the action reads **Regenerating…** and
cannot be selected again. The option is hidden when the connected environment needs a server update.
