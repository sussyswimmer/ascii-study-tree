// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::ExitCode;

fn main() -> ExitCode {
    // A browser starts this same program to reach the running app (the link lock).
    if tilth_lib::nativehost::asked() {
        return tilth_lib::nativehost::run();
    }
    tilth_lib::run();
    ExitCode::SUCCESS
}
