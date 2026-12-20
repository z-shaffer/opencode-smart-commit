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
    const Models = ctx.GetService("Models");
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
    const messageEditor = ctx.CreateEditor("");
    let disposed = false;
    let busy = false;
    let committing = false;
    let pendingDirectory = "";
    let pendingFiles = 0;
    let summarySource = "local";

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

    // Free models rotate over time, so pick from the live catalog instead of
    // hardcoding one: prefer the model the current session runs, then the
    // first cost-free chat model. "Free" is the catalog's zero-price mark; a
    // free model can still have its own daily request limit.
    function zeroCost(entry) {
        let cost = entry && entry.cost;
        if (Array.isArray(cost)) cost = cost[0];
        if (!cost || typeof cost !== "object") return false;
        return Number(cost.input) === 0 && Number(cost.output) === 0;
    }

    function usable(entry) {
        if (!entry || !entry.providerId || !entry.modelId) return false;
        if (entry.free === true && entry.paid !== true) return true;
        if (entry.free === false || entry.paid === true) return false;
        return false;
    }

    async function pickFreeModel() {
        const routed = Sessions.Routed();
        let list = [];
        try {
            list = Models.List() || [];
        } catch (_err) {
            list = [];
        }
        const free = [];
        for (let i = 0; i < list.length; i++) {
            if (usable(list[i])) free.push(list[i]);
        }
        if (free.length === 0) {
            // The window catalog does not always mark entries free, so read
            // the server's model list and fall back to zero-price chat models.
            try {
                const res = await Server.RequestAsync("GET", "/api/model", null, { timeout: 15 });
                const json = res && res.ok ? responseJson(res) : null;
                const entries = json && Array.isArray(json.data) ? json.data : [];
                for (let j = 0; j < entries.length; j++) {
                    const e = entries[j];
                    if (!e || !e.providerID || !e.id) continue;
                    if (e.type && e.type !== "chat") continue;
                    if (e.enabled === false) continue;
                    if (!zeroCost(e)) continue;
                    free.push({ providerId: e.providerID, modelId: e.id });
                }
            } catch (_err) {
                // No catalog: the local summary fallback still runs.
            }
        }
        if (routed && routed.providerId && routed.modelId) {
            for (let k = 0; k < free.length; k++) {
                if (free[k].providerId === routed.providerId && free[k].modelId === routed.modelId) {
                    return free[k];
                }
            }
        }
        for (let n = 0; n < free.length; n++) {
            if (free[n].providerId === "opencode") return free[n];
        }
        return free.length > 0 ? free[0] : null;
    }

    // One model call in a hidden, throwaway session so the prompt runs with a
    // clean context (the current session's conversation would leak into it).
    async function generateMessage(dir, prompt) {
        const model = await pickFreeModel();
        if (!model) return { text: "", model: "" };
        const name = model.providerId + "/" + model.modelId;
        let sessionId = "";
        try {
            const created = await Server.RequestAsync(
                "POST",
                "/api/session",
                {
                    title: "Commit summary",
                    location: { directory: dir },
                    model: { providerID: model.providerId, id: model.modelId },
                },
                { timeout: 20 }
            );
            if (!created || !created.ok) return "";
            const createdJson = responseJson(created);
            const info = createdJson && createdJson.data ? createdJson.data : createdJson;
            if (!info || typeof info.id !== "string" || info.id.length === 0) return "";
            sessionId = info.id;
            try {
                Sessions.SetOwner(sessionId, { hideFromList: true });
            } catch (_err) {
                // Hiding is best effort; the session is deleted below anyway.
            }
            const gen = await Server.RequestAsync(
                "POST",
                "/api/session/" + Server.EncodeUri(sessionId) + "/generate",
                { prompt: prompt },
                { timeout: GENERATE_TIMEOUT_SECONDS }
            );
            if (!gen || !gen.ok) return { text: "", model: name };
            return {
                text: summary.cleanMessage(summary.parseGenerated(responseJson(gen))),
                model: name,
            };
        } catch (_err) {
            // Offline, no free model, or generation failed: use the local
            // fallback summary instead.
            return { text: "", model: name };
        } finally {
            if (sessionId) {
                try {
                    await Server.RequestAsync(
                        "DELETE",
                        "/api/session/" + Server.EncodeUri(sessionId),
                        null,
                        { timeout: 20 }
                    );
                } catch (_err) {
                    // The session is hidden, so a failed delete is invisible.
                }
            }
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
                Toast.Show({
                    title: t("commit.nothing"),
                    description: t("commit.nothingDetail"),
                });
                return;
            }

            const head = await git(dir, ["rev-parse", "--verify", "HEAD"]);
            const diffBase = head.ok ? ["diff", "HEAD"] : ["diff"];
            const diff = await git(dir, diffBase.concat(["--no-color", "--no-ext-diff"]));
            const stat = await git(dir, diffBase.concat(["--stat", "--no-color"]));

            const diffText = summary.truncate(diff.ok ? diff.stdout || "" : "", MAX_DIFF_CHARS);
            const generated = await generateMessage(dir, summary.buildPrompt(statusText, diffText));
            let message = generated.text;
            summarySource = message ? generated.model : "local";
            if (!message) {
                message = summary.heuristicMessage(
                    statusText,
                    stat.ok ? stat.stdout || "" : "",
                    diffText
                );
            }

            const fileCount = summary.countFiles(statusText);
            pendingDirectory = dir;
            pendingFiles = fileCount;
            messageEditor.SetText(message);
            Dialog.Open("commit-message");
        } catch (err) {
            Toast.Error(t("commit.failed"), String(err));
        } finally {
            busy = false;
            bump();
        }
    }

    // ---------------------------------------------------------------------
    // Commit from the dialog's editor
    // ---------------------------------------------------------------------

    async function finishCommit() {
        if (committing || disposed) return;
        const message = summary.cleanMessage(messageEditor.Text());
        if (!message) {
            Toast.Error(t("commit.failed"), t("commit.empty"));
            return;
        }
        const dir = pendingDirectory;
        if (!dir) return;
        committing = true;
        Dialog.Close();
        try {
            const add = await git(dir, ["add", "-A"]);
            if (!add.ok) {
                Toast.Error(t("commit.failed"), gitError(add));
                return;
            }
            const commit = await git(dir, ["commit", "-m", message]);
            if (!commit.ok) {
                Toast.Error(t("commit.failed"), gitError(commit));
                return;
            }
            Toast.Success(t("commit.committed"), message.split("\n")[0]);
        } catch (err) {
            Toast.Error(t("commit.failed"), String(err));
        } finally {
            committing = false;
        }
    }

    // ---------------------------------------------------------------------
    // Contribution: the commit message dialog with a multiline editor
    // ---------------------------------------------------------------------

    ctx.AddDialog({
        id: "commit-message",
        title: t("commit.dialogTitle"),
        render: (view) =>
            ui.col({ key: "commit-dialog", w: "full", gap: 12 }, [
                ui.text(t("commit.dialogBody", { files: pendingFiles }), {
                    key: "commit-dialog-hint",
                    size: 12,
                    color: "text-weak",
                    wrap: true,
                }),
                ui.text(
                    summarySource === "local"
                        ? t("commit.sourceLocal")
                        : t("commit.sourceModel", { model: summarySource }),
                    {
                        key: "commit-dialog-source",
                        size: 11,
                        color: "text-weaker",
                        wrap: true,
                    }
                ),
                ui.field({
                    key: "commit-message-field",
                    editor: messageEditor,
                    multiline: true,
                    minH: 96,
                    maxH: 220,
                }),
                ui.row({ key: "commit-dialog-actions", w: "full", gap: 8, justify: "end" }, [
                    ui.button({
                        key: "commit-cancel",
                        text: t("commit.cancel"),
                        variant: "ghost",
                        onPress: view.Handler(() => Dialog.Close()),
                    }),
                    ui.button({
                        key: "commit-confirm",
                        text: t("commit.confirm"),
                        variant: "primary",
                        onPress: view.Handler(() => {
                            task.spawn(() => finishCommit());
                        }),
                    }),
                ]),
            ]),
    });

    // ---------------------------------------------------------------------
    // Contribution: green Commit button in the side panel's tab strip
    // ---------------------------------------------------------------------

    ctx.AddSlot({
        id: "commit",
        at: "session.panel.end",
        order: 5,
        render: (view, props) => {
            if (disposed) return null;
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
