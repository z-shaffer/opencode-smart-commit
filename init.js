"use strict";

// Smart Commit: a green Commit button in the session side panel (the right
// Review panel's tab strip). Pressing it reads the workspace's pending git
// changes, has the server's default model write a commit message, lets the
// user edit it in a dialog, and commits. lib/summary.js holds the pure text
// helpers and lib/views.js the button.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const summary = require("./lib/summary");
const viewsModule = require("./lib/views");

const MAX_DIFF_CHARS = 14000;
const GIT_TIMEOUT_SECONDS = 30;
const GENERATE_TIMEOUT_SECONDS = 90;

module.exports = plugin.defineWindow((ctx) => {
    const Sessions = ctx.GetService("Sessions");
    const Server = ctx.GetService("Server");
    const Dialog = ctx.GetService("Dialog");
    const Toast = ctx.GetService("Toast");
    const Popover = ctx.GetService("Popover");
    const I18n = ctx.GetService("I18n");
    const Theme = ctx.GetService("Theme");

    let Process = null;
    try {
        Process = ctx.GetService("Process");
    } catch (_err) {
        Process = null;
    }

    const views = viewsModule.createViews({ ui: ui, i18n: I18n });

    // ---------------------------------------------------------------------
    // Plugin state
    // ---------------------------------------------------------------------

    const changed = ctx.CreateSignal();
    let disposed = false;
    let busy = false;
    let buttonShown = false;

    function bump() {
        if (disposed) return;
        try {
            changed.Fire();
        } catch (_err) {
            // A redraw request must never break the commit flow.
        }
    }

    function t(key, args) {
        return I18n.T(key, args);
    }

    function directoryFor(props) {
        if (props && typeof props.directory === "string" && props.directory.length > 0) {
            return props.directory;
        }
        const routed = Sessions.Routed();
        return routed && typeof routed.directory === "string" ? routed.directory : "";
    }

    // Short status near the button: a compact anchored popover when the button
    // is on screen, the host toast otherwise. Toasts are host-sized, so a one
    // line message leaves a lot of empty space.
    function showStatus(message) {
        if (buttonShown && !disposed) {
            try {
                Popover.Open({
                    id: "commit-status",
                    anchorKey: "smart-commit-button",
                    triggerKey: "smart-commit-button",
                    side: "bottom",
                    align: "end",
                    gap: 8,
                    data: { message: message },
                });
                task.delay(3.5, () => {
                    try {
                        Popover.Close();
                    } catch (_err) {
                        // Already closed.
                    }
                });
                return;
            } catch (_err) {
                // Fall through to the toast.
            }
        }
        Toast.Info(message);
    }

    // ---------------------------------------------------------------------
    // Git helpers (local processes)
    // ---------------------------------------------------------------------

    async function git(dir, args, timeout) {
        if (!Process) {
            return { ok: false, code: undefined, stdout: "", stderr: "", error: "process capability unavailable", timedOut: false };
        }
        try {
            return await Process.RunAsync({
                program: "git",
                args: args,
                cwd: dir,
                timeout: timeout || GIT_TIMEOUT_SECONDS,
            });
        } catch (err) {
            return { ok: false, code: undefined, stdout: "", stderr: "", error: String(err), timedOut: false };
        }
    }

    function gitError(out) {
        if (!out) return "";
        const text = (out.stderr || "").trim() || (out.stdout || "").trim() || out.error || "";
        return text.length > 300 ? text.slice(0, 300) + "…" : text;
    }

    // ---------------------------------------------------------------------
    // Commit flow
    // ---------------------------------------------------------------------

    function responseJson(res) {
        if (!res) return null;
        if (res.json !== undefined) return res.json;
        if (typeof res.text === "string" && res.text.length > 0) {
            try {
                return JSON.parse(res.text);
            } catch (_err) {
                return null;
            }
        }
        return null;
    }

    async function generateMessage(prompt) {
        try {
            const res = await Server.RequestAsync(
                "POST",
                "/api/experimental/generate/text",
                { prompt: prompt },
                { timeout: GENERATE_TIMEOUT_SECONDS }
            );
            if (!res || !res.ok) return "";
            return summary.cleanMessage(summary.parseGenerated(responseJson(res)));
        } catch (_err) {
            // No model configured, offline, or generation failed: use the
            // local fallback summary instead.
            return "";
        }
    }

    async function commitFlow(props) {
        if (busy || disposed) return;
        const dir = directoryFor(props);
        if (!dir) {
            Toast.Error(t("commit.failed"), t("commit.noDirectory"));
            return;
        }
        busy = true;
        bump();
        try {
            const repo = await git(dir, ["rev-parse", "--is-inside-work-tree"]);
            if (!repo.ok || repo.stdout.trim() !== "true") {
                Toast.Error(t("commit.failed"), t("commit.notRepo"));
                return;
            }

            const status = await git(dir, ["status", "--porcelain"]);
            if (!status.ok) {
                Toast.Error(t("commit.failed"), gitError(status));
                return;
            }
            const statusText = status.stdout || "";
            if (statusText.trim().length === 0) {
                showStatus(t("commit.nothing"));
                return;
            }

            const head = await git(dir, ["rev-parse", "--verify", "HEAD"]);
            const diffBase = head.ok ? ["diff", "HEAD"] : ["diff"];
            const diff = await git(dir, diffBase.concat(["--no-color", "--no-ext-diff"]));
            const stat = await git(dir, diffBase.concat(["--stat", "--no-color"]));

            const diffText = summary.truncate(diff.ok ? diff.stdout || "" : "", MAX_DIFF_CHARS);
            let message = await generateMessage(summary.buildPrompt(statusText, diffText));
            if (!message) {
                message = summary.heuristicMessage(
                    statusText,
                    stat.ok ? stat.stdout || "" : "",
                    diffText
                );
            }

            const fileCount = summary.countFiles(statusText);
            const edited = await Dialog.PromptAsync({
                title: t("commit.dialogTitle"),
                body: t("commit.dialogBody", { files: fileCount }),
                initial: message,
                placeholder: t("commit.placeholder"),
                confirmLabel: t("commit.confirm"),
                cancelLabel: t("commit.cancel"),
            });
            if (edited === null || edited === undefined) return;
            const finalMessage = summary.cleanMessage(edited);
            if (!finalMessage) {
                Toast.Error(t("commit.failed"), t("commit.empty"));
                return;
            }

            const add = await git(dir, ["add", "-A"]);
            if (!add.ok) {
                Toast.Error(t("commit.failed"), gitError(add));
                return;
            }
            const commit = await git(dir, ["commit", "-m", finalMessage]);
            if (!commit.ok) {
                Toast.Error(t("commit.failed"), gitError(commit));
                return;
            }
            Toast.Success(t("commit.committed"), finalMessage.split("\n")[0]);
        } catch (err) {
            Toast.Error(t("commit.failed"), String(err));
        } finally {
            busy = false;
            bump();
        }
    }

    // ---------------------------------------------------------------------
    // Contribution: green Commit button in the side panel's tab strip
    // ---------------------------------------------------------------------

    ctx.AddSlot({
        id: "commit",
        at: "session.panel.end",
        order: 5,
        render: (view, props) => {
            if (disposed) return null;
            buttonShown = true;
            const directory = directoryFor(props);
            const version = [
                String(changed.Version()),
                busy ? "busy" : "idle",
                safeThemeId(),
                safeLocale(),
                directory,
            ].join(":");
            return view.Memo("smart-commit", version, () =>
                views.renderCommitButton(
                    view,
                    { busy: busy },
                    {
                        commit: () => {
                            task.spawn(() => commitFlow(props));
                        },
                    }
                )
            );
        },
    });

    // ---------------------------------------------------------------------
    // Contribution: compact status popover anchored to the button
    // ---------------------------------------------------------------------

    ctx.AddPopover({
        id: "commit-status",
        width: 190,
        render: (view, props) => {
            const message =
                props && props.data && typeof props.data.message === "string" ? props.data.message : "";
            return views.renderStatusPopover(view, { message: message });
        },
    });

    // ---------------------------------------------------------------------
    // Command
    // ---------------------------------------------------------------------

    ctx.AddCommand({
        id: "commit",
        title: t("commands.commitTitle"),
        description: t("commands.commitDescription"),
        keywords: "commit git summary message review",
        run: () => {
            task.spawn(() => commitFlow(null));
        },
    });

    // ---------------------------------------------------------------------
    // Lifecycle
    // ---------------------------------------------------------------------

    function safeThemeId() {
        try {
            const theme = Theme.Current();
            return theme && theme.id ? String(theme.id) : "";
        } catch (_err) {
            return "";
        }
    }

    function safeLocale() {
        try {
            const loc = I18n.Locale();
            return loc && loc.id ? String(loc.id) : "";
        } catch (_err) {
            return "";
        }
    }

    Theme.Changed.Connect(() => bump());
    I18n.Changed.Connect(() => bump());

    ctx.Disposing.Connect(() => {
        disposed = true;
    });
});
