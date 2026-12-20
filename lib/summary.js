"use strict";

// Pure text helpers for the commit summary: prompt building, cleanup of the
// model's reply and a local fallback message. Nothing here touches services.

function truncate(text, max) {
    var s = typeof text === "string" ? text : "";
    if (!(max > 0) || s.length <= max) return s;
    return s.slice(0, max) + "\n… (diff truncated)";
}

function countFiles(statusText) {
    var lines = String(statusText || "").split("\n");
    var n = 0;
    for (var i = 0; i < lines.length; i++) {
        if (lines[i].trim().length > 0) n++;
    }
    return n;
}

function buildPrompt(statusText, diffText) {
    var parts = [
        "Write a git commit message for these changes.",
        "",
        "Rules:",
        "- First line: an imperative subject, at most 72 characters, no trailing period.",
        "- Then a blank line and 1-3 short bullets when the change is not trivial.",
        "- Say what changed and why, not which files changed.",
        "- Reply with the commit message only: no code fences, no quotes, no preamble.",
        "",
        "Changed files (git status --porcelain):",
        String(statusText || "").trim(),
    ];
    var diff = String(diffText || "").trim();
    if (diff.length > 0) {
        parts.push("", "Diff:", diff);
    }
    return parts.join("\n");
}

function cleanMessage(text) {
    var s = typeof text === "string" ? text : "";
    s = s.replace(/\r\n/g, "\n").trim();
    if (!s) return "";
    // Strip a wrapping code fence.
    var fence = s.match(/^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n?```$/);
    if (fence) s = fence[1].trim();
    // Drop a leading label such as "Commit message:".
    s = s.replace(/^(commit message|message|subject)\s*:\s*/i, "").trim();
    // Unwrap a fully quoted message.
    if (s.length > 1 && /^["']/.test(s) && /["']$/.test(s)) {
        s = s.slice(1, -1).trim();
    }
    if (s.length > 4000) s = s.slice(0, 4000).trim();
    return s;
}

function parseGenerated(json) {
    if (!json || typeof json !== "object") return "";
    var d = json.data && typeof json.data === "object" ? json.data : json;
    return typeof d.text === "string" ? d.text : "";
}

function heuristicMessage(statusText, statText) {
    var n = countFiles(statusText);
    var subject = n === 1 ? "Update 1 file" : "Update " + n + " files";
    var body = [];
    var stat = String(statText || "").trim();
    if (stat) {
        var statLines = stat.split("\n");
        var tail = statLines[statLines.length - 1].trim();
        if (tail.length > 0) body.push(tail);
    }
    var lines = String(statusText || "").split("\n");
    var shown = 0;
    for (var i = 0; i < lines.length && shown < 8; i++) {
        var line = lines[i];
        if (line.trim().length === 0) continue;
        var code = line.slice(0, 2).trim();
        var path = line.slice(3).trim();
        if (!path) continue;
        body.push("- " + path + " (" + code + ")");
        shown++;
    }
    if (n > shown) body.push("- … and " + (n - shown) + " more");
    return body.length > 0 ? subject + "\n\n" + body.join("\n") : subject;
}

module.exports = {
    truncate: truncate,
    countFiles: countFiles,
    buildPrompt: buildPrompt,
    cleanMessage: cleanMessage,
    parseGenerated: parseGenerated,
    heuristicMessage: heuristicMessage,
};
