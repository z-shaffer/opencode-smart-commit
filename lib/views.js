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
                        ? ui.loader({ key: "smart-commit-loader", size: 11, color: GREEN.ink })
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
    };
}

module.exports = { createViews: createViews };
