# Smart Commit (OpenCode Desktop plugin)

A green **Commit** button in the session side panel (the right-hand Review panel's tab strip). Press it and it:

1. Reads the pending git changes in the session's workspace (`git status`, `git diff HEAD`).
2. Asks a free model from the server's model catalog for a commit message summarizing what the changes do.
3. Opens an editable text box with that summary (you can rewrite it before committing).
4. Stages the changes (`git add -A`) and commits them with your message.

If model generation is unavailable (no model configured, offline, or the request fails), the text box falls back to a locally built summary from the changed file list and diffstat.

## OpenCode Desktop support

- Plugin contract: **1.22** (OpenCode Desktop V2 GUI plugin API)
- Uses the `session.panel.end` slot (actions after the side panel's tabs)
- Verified against OpenCode Desktop **v2.6.5**

## Install (local plugin folder)

1. Copy this folder to your OpenCode desktop plugins directory:

   - Windows: `%APPDATA%\rune-opencode.stable\plugins\smart-commit\`
   - The folder should contain `plugin.toml` and `init.js`.

2. Restart OpenCode Desktop, then enable it in Settings > Extensions > Plugins if needed.

### Dev / temporary load

```powershell
& "$env:LOCALAPPDATA\Programs\ai.opencode.desktop\opencode-desktop.exe" --plugin-dir "C:\path\to\opencode-smart-commit"
```

## Behavior

- **Placement:** `session.panel.end`, at the end of the right side panel's tab strip, beside the Review tab's actions.
- **Button:** solid green gradient with a check icon; it shows a spinner and "Summarizing…" while the message is being written.
- **Dialog:** the generated message is prefilled and editable; a line under the hint names the model that wrote it (or says it is the local summary); **Commit** commits, **Cancel** does nothing.
- **Command:** `Smart Commit: Commit changes` runs the same flow from the command palette.
- **Errors surface as toasts** (not a git repository, nothing to commit, commit hooks or identity errors, and so on).

## What it runs

- `git rev-parse --is-inside-work-tree`, `git status --porcelain`, `git diff HEAD` (or `git diff` before the first commit), `git diff --stat`
- `git add -A` and `git commit -m <message>` only after you confirm the dialog

## Data sources

- The local OpenCode server's model catalog (`Models.List`) picks the model: the session's own model when it is free, otherwise the first cost-free model in the catalog (so rotated-in free models are picked up automatically).
- `POST /api/session` creates a hidden, throwaway session with that model, `POST /api/session/{id}/generate` writes the summary in it with a clean context, and `DELETE /api/session/{id}` removes it again.
- When no free model is available or generation fails, the message is built locally from the changed file list, the diffstat and the diff's hunk headers.

## Privacy

- The diff text is sent to a free model through your local OpenCode server to write the commit message; the temporary session is hidden from the sidebar and deleted right after.
- Nothing is committed until you confirm the dialog.
- The `process` capability is used for local git commands; `server-write` is used for the text-generation request.

## Development notes

- Plain CommonJS JavaScript (`init.js` + `lib/*.js`), no build step.
- `lib/summary.js` is pure text logic (prompt, cleanup, fallback); `lib/views.js` builds the button with `ui.*` nodes.
- The button uses a fixed green gradient with white ink so it reads as the commit action in both light and dark themes.

## License

MIT (see `LICENSE`).
