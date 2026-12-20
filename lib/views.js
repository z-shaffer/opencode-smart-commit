"use strict";

// Presentation for the green Commit button in the side panel's tab strip.

function createViews(deps) {
    var ui = deps.ui;
    var I18n = deps.i18n;

    function t(key, args) {
        return I18n.T(key, args);
    }

    var GREEN = {
        fill: ["#34d399", "#16a34a"],
        hover: "#16a34a",
        press: "#15803d",
        border: "#15803d",
        ink: "#ffffff",
    };

    // Compact status card shown in the anchored popover: a centered icon and
    // one line of text, so it reads as a small deliberate bubble instead of a
    // wide toast with empty space.
    function renderStatusPopover(view, m) {
        var message = m && typeof m.message === "string" ? m.message : "";
        if (!message) return null;
        return ui.col(
            { key: "commit-status", w: "full", pad: 14, gap: 9, align: "center", center: true },
            [
                ui.box(
                    {
                        key: "commit-status-icon",
                        w: 28,
                        h: 28,
                        radius: 14,
                        center: true,
                        fill: "status-success-bg",
                    },
                    [ui.icon("circle-check", { key: "commit-status-check", size: 15, color: "status-success" })]
                ),
                ui.text(message, {
                    key: "commit-status-text",
                    size: 12,
                    weight: "medium",
                    color: "text-base",
                    textAlign: "center",
                    w: "full",
                }),
            ]
        );
    }

    function renderCommitButton(view, m, actions) {
        var busy = !!(m && m.busy);
        return ui.row({ key: "smart-commit", align: "center", ml: 6 }, [
            ui.box(
                {
                    key: "smart-commit-button",
                    role: "button",
                    label: t("commit.button"),
                    help: busy ? t("commit.busy") : t("commit.help"),
                    helpSide: "top",
                    h: 24,
                    px: 10,
                    gap: 5,
                    radius: 7,
                    center: true,
                    gradient: GREEN.fill,
                    angle: 135,
                    border: GREEN.border,
                    hover: GREEN.hover,
                    press: GREEN.press,
                    hoverTransition: "default",
                    pressScale: 0.96,
                    focusable: true,
                    disabled: busy,
                    opacity: busy ? 0.7 : 1,
                    onPress: view.Handler(function () {
                        if (!busy) actions.commit();
                    }),
                },
                [
                    busy
                        ? ui.loader({ key: "smart-commit-loader", size: 11 })
                        : ui.icon("circle-check", { key: "smart-commit-icon", size: 12, color: GREEN.ink }),
                    ui.text(busy ? t("commit.summarizing") : t("commit.button"), {
                        key: "smart-commit-label",
                        size: 11.5,
                        weight: "semibold",
                        color: GREEN.ink,
                        noWrap: true,
                    }),
                ]
            ),
        ]);
    }

    return {
        renderCommitButton: renderCommitButton,
        renderStatusPopover: renderStatusPopover,
    };
}

module.exports = { createViews: createViews };
