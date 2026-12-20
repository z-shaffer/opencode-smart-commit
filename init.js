"use strict";

// Smart Commit: a green Commit button in the session side panel. Pressing it
// switches the current session to a free model, asks the session's agent to
// commit the pending changes with a summarizing commit message, and restores
// the model you were using once that turn finishes.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const viewsModule = require("./lib/views");

const GIT_TIMEOUT_SECONDS = 30;
const MODEL_CHECK_SECONDS = 2;
const MODEL_CHECK_GRACE_MS = 15000;
const MODEL_CHECK_LIMIT_MS = 15 * 60 * 1000;

module.exports = plugin.defineWindow((ctx) => {
    const Sessions = ctx.GetService("Sessions");
    const Server = ctx.GetService("Server");
    const Toast = ctx.GetService("Toast");
    const Models = ctx.GetService("Models");
    const I18n = ctx.GetService("I18n");
    const Theme = ctx.GetService("Theme");
    const System = ctx.GetService("System");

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
    let delegated = null;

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

    function nowMs() {
        try {
            return System.Now();
        } catch (_err) {
            return Date.now();
        }
    }

    function directoryFor(props) {
        if (props && typeof props.directory === "string" && props.directory.length > 0) {
            return props.directory;
        }
        const routed = Sessions.Routed();
        return routed && typeof routed.directory === "string" ? routed.directory : "";
    }

    function sessionFor(props) {
        if (props && typeof props.sessionId === "string" && props.sessionId.length > 0) {
            return Sessions.Get(props.sessionId) || null;
        }
        return Sessions.Routed();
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
    // Free model detection
    // ---------------------------------------------------------------------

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

    async function pickFreeModel(session) {
        let list = [];
        try {
            list = Models.List() || [];
        } catch (_err) {
            list = [];
        }
        const free = [];
        for (let i = 0; i < list.length; i++) {
            const m = list[i];
            if (!m || !m.providerId || !m.modelId) continue;
            if (m.free === true && m.paid !== true) {
                free.push({ providerID: m.providerId, id: m.modelId });
            }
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
                    free.push({ providerID: e.providerID, id: e.id });
                }
            } catch (_err) {
                // No catalog: report that no free model is available.
            }
        }
        if (session && session.providerId && session.modelId) {
            for (let k = 0; k < free.length; k++) {
                if (free[k].providerID === session.providerId && free[k].id === session.modelId) {
                    return free[k];
                }
            }
        }
        for (let n = 0; n < free.length; n++) {
            if (free[n].providerID === "opencode") return free[n];
        }
        return free.length > 0 ? free[0] : null;
    }

    // ---------------------------------------------------------------------
    // Model switching and restore
    // ---------------------------------------------------------------------

    async function switchModel(sessionId, model) {
        try {
            const res = await Server.RequestAsync(
                "POST",
                "/api/session/" + Server.EncodeUri(sessionId) + "/model",
                { model: model },
                { timeout: 20 }
            );
            return !!(res && res.ok);
        } catch (_err) {
            return false;
        }
    }

    function modelRef(session) {
        if (!session || !session.providerId || !session.modelId) return null;
        const ref = { providerID: session.providerId, id: session.modelId };
        if (session.variant) ref.variant = session.variant;
        return ref;
    }

    function sameModel(a, b) {
        return !!(a && b && a.providerID === b.providerID && a.id === b.id);
    }

    async function restoreModel() {
        const d = delegated;
        if (!d) return;
        delegated = null;
        if (d.check) {
            try {
                d.check.cancel();
            } catch (_err) {
                // Already fired.
            }
        }
        bump();
        if (!d.original) return;
        const session = Sessions.Get(d.sessionId);
        // Only restore when the session still runs the model we switched it
        // to; a model the user picked meanwhile is left alone.
        if (!session || session.providerId !== d.free.providerID || session.modelId !== d.free.id) {
            return;
        }
        if (await switchModel(d.sessionId, d.original)) {
            Toast.Info(t("commit.modelRestored"), d.original.id);
        }
    }

    function scheduleModelCheck(delay) {
        if (!delegated || disposed) return;
        delegated.check = task.delay(delay, () => {
            if (!delegated || disposed) return;
            delegated.check = null;
            const session = Sessions.Get(delegated.sessionId);
            const elapsed = nowMs() - delegated.startedAt;
            if (elapsed > MODEL_CHECK_LIMIT_MS) {
                restoreModel();
                return;
            }
            if (session && session.busy) {
                delegated.seenBusy = true;
                scheduleModelCheck(MODEL_CHECK_SECONDS);
                return;
            }
            if (delegated.seenBusy || elapsed > MODEL_CHECK_GRACE_MS) {
                restoreModel();
                return;
            }
            scheduleModelCheck(MODEL_CHECK_SECONDS);
        });
    }

    // ---------------------------------------------------------------------
    // Commit flow: switch model, prompt the session, restore afterwards
    // ---------------------------------------------------------------------

    async function commitFlow(props) {
        if (busy || delegated || disposed) return;
        const dir = directoryFor(props);
        const session = sessionFor(props);
        if (!dir) {
            Toast.Error(t("commit.failed"), t("commit.noDirectory"));
            return;
        }
        if (!session || !session.id) {
            Toast.Error(t("commit.failed"), t("commit.noSession"));
            return;
        }
        if (session.busy) {
            Toast.Info(t("commit.sessionBusy"));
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
            if ((status.stdout || "").trim().length === 0) {
                Toast.Show({
                    title: t("commit.nothing"),
                    description: t("commit.nothingDetail"),
                });
                return;
            }

            const free = await pickFreeModel(session);
            if (!free) {
                Toast.Error(t("commit.failed"), t("commit.noFreeModel"));
                return;
            }

            const original = modelRef(session);
            const alreadyFree = sameModel(original, free);
            if (!alreadyFree) {
                if (!original) {
                    Toast.Error(t("commit.failed"), t("commit.unknownModel"));
                    return;
                }
                if (!(await switchModel(session.id, free))) {
                    Toast.Error(t("commit.failed"), t("commit.switchFailed"));
                    return;
                }
            }

            let sent = null;
            try {
                sent = await Server.RequestAsync(
                    "POST",
                    "/api/session/" + Server.EncodeUri(session.id) + "/prompt",
                    { text: t("commit.prompt") },
                    { timeout: 20 }
                );
            } catch (_err) {
                sent = null;
            }
            if (!sent || !sent.ok) {
                if (!alreadyFree && original) await switchModel(session.id, original);
                Toast.Error(t("commit.failed"), t("commit.promptFailed"));
                return;
            }

            delegated = {
                sessionId: session.id,
                free: free,
                original: alreadyFree ? null : original,
                startedAt: nowMs(),
                seenBusy: false,
                check: null,
            };
            scheduleModelCheck(MODEL_CHECK_SECONDS);
            Toast.Info(t("commit.delegated"), free.id);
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
            const directory = directoryFor(props);
            const version = [
                String(changed.Version()),
                busy || delegated ? "busy" : "idle",
                safeThemeId(),
                safeLocale(),
                directory,
            ].join(":");
            return view.Memo("smart-commit", version, () =>
                views.renderCommitButton(
                    view,
                    { busy: busy || !!delegated },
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
        if (delegated && delegated.check) {
            try {
                delegated.check.cancel();
            } catch (_err) {
                // Already fired.
            }
        }
        delegated = null;
    });
});
