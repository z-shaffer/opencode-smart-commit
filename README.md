# Smart Commit (OpenCode Desktop plugin)

A green **Commit** button in the session side panel (the right-hand Review panel's tab strip). No dialog: pressing it

1. checks the workspace for pending git changes,
2. switches the current session to a cost-free model from the live catalog (so the work doesn't spend your paid model),
3. sends a commit instruction into the session, so the agent stages the changes, writes a commit message summarizing them, and commits,
4. switches the session back to the model you were using once that turn finishes.

If the session already runs a free model, the switch is skipped (and nothing is restored). If you pick a model yourself while the turn runs, your choice is kept.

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
- **Button:** solid green gradient with a check icon; it shows a spinner and "Committing…" while the delegated turn is running.
- **Free model only:** the model is detected from the live catalog each time (the session's model when it is free, otherwise the first zero-cost chat model), so rotated-in free models are picked up automatically. "Free" means zero price; free models can still have their own daily request limit.
- **Restores your model:** a poll every 2 s watches the session; once the delegated turn has run and the session is idle, the previous model is switched back (with a toast). If the turn never starts, the model is restored after 15 s.
- **Command:** `Smart Commit: Commit changes` runs the same flow from the command palette.
- **Messages:** toasts report the switch ("Committing with …"), the restore, "Nothing to commit" (two lines), a busy session, or a failure.

## What it runs

- Locally: `git rev-parse --is-inside-work-tree` and `git status --porcelain`, to decide whether there is anything to commit.
- Through your session's agent (after the model switch): `git add -A`, a commit message it writes, and `git commit`.

## Data sources

- `Models.List` (the window's model catalog) and `GET /api/model` (the server's catalog with prices) choose the free model.
- `POST /api/session/{id}/model` switches the model, `POST /api/session/{id}/prompt` sends the commit instruction, and the same model endpoint restores the previous model.

## Privacy

- The commit instruction is sent to a free model through your local OpenCode server. The instruction asks the agent to inspect the workspace and commit; nothing leaves through this plugin directly.
- Nothing is committed until the agent runs the commit in the session you pressed the button in.

## Development notes

- Plain CommonJS JavaScript (`init.js` + `lib/*.js`), no build step.
- `lib/views.js` builds the button with `ui.*` nodes.
- The button uses a fixed green gradient with white ink so it reads as the commit action in both light and dark themes.

## License

MIT (see `LICENSE`).
