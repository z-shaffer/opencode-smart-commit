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
        "- Reply with the commit message only: no code fences, no quotes, no preamble, no tools.",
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

function changedSymbols(diffText, max) {
    var out = [];
    var seen = {};
    var lines = String(diffText || "").split("\n");
    for (var i = 0; i < lines.length && out.length < max; i++) {
        var m = lines[i].match(/^@@[^@]*@@\s*(.*)$/);
        if (!m) continue;
        var context = m[1].trim().replace(/\s+/g, " ");
        if (!context || seen[context]) continue;
        seen[context] = true;
        out.push(context);
    }
    return out;
}

function baseName(path) {
    var parts = String(path || "").split("/");
    return parts[parts.length - 1] || path;
}

function heuristicMessage(statusText, statText, diffText) {
    var lines = [];
    var raw = String(statusText || "").split("\n");
    for (var i = 0; i < raw.length; i++) {
        if (raw[i].trim().length > 0) lines.push(raw[i]);
    }
    var n = lines.length;
    var added = 0;
    var deleted = 0;
    var docs = 0;
    var tests = 0;
    var paths = [];
    for (var k = 0; k < lines.length; k++) {
        var code = lines[k].slice(0, 2).trim();
        var path = lines[k].slice(3).trim();
        if (!path) continue;
        paths.push(path);
        if (code === "??" || code === "A") added++;
        else if (code === "D") deleted++;
        if (/\.(md|mdx|txt|rst)$/i.test(path)) docs++;
        if (/(^|\/)(tests?|spec|__tests__)\//i.test(path) || /\.(test|spec)\.[a-z]+$/i.test(path)) tests++;
    }

    var subject;
    if (n === 0) subject = "Update workspace";
    else if (added === n) subject = n === 1 ? "Add " + baseName(paths[0]) : "Add " + n + " files";
    else if (deleted === n) subject = n === 1 ? "Remove " + baseName(paths[0]) : "Remove " + n + " files";
    else if (docs === n) subject = "Update docs";
    else if (tests === n) subject = "Update tests";
    else subject = n === 1 ? "Update " + baseName(paths[0]) : "Update " + n + " files";

    var body = [];
    var stat = String(statText || "").trim();
    if (stat) {
        var statLines = stat.split("\n");
        var tail = statLines[statLines.length - 1].trim();
        if (tail.length > 0) body.push(tail);
    }
    var shown = 0;
    for (var j = 0; j < lines.length && shown < 6; j++) {
        var c = lines[j].slice(0, 2).trim();
        var p = lines[j].slice(3).trim();
        if (!p) continue;
        body.push("- " + p + " (" + c + ")");
        shown++;
    }
    if (n > shown) body.push("- … and " + (n - shown) + " more");
    var symbols = changedSymbols(diffText, 4);
    if (symbols.length > 0) body.push("Changed: " + symbols.join("; "));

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
