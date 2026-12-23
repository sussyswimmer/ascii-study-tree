/**
 * The mini widget's page (CLAUDE.md 2.8 "Widget", src-tauri/src/widget.rs). A placeholder with the window's three actions, until P7's interface draws the
 * tree and the timer here. Rust opens the window unfocused and destroys it when the widget is turned off.
 */
import { invoke } from "@tauri-apps/api/core";

function on(id: string, act: () => Promise<unknown>): void {
  document.getElementById(id)?.addEventListener("click", () => {
    act().catch((e: unknown) => console.error(e));
  });
}

on("widget-toggle", () => invoke("toggle_focus"));
on("widget-open", () => invoke("open_garden", { compose: false }));
on("widget-close", () => invoke("set_widget", { on: false }));
