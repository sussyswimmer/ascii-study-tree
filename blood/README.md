# Tilth in Blood

The same study garden as the app in `../src` and `../src-tauri`, written in [Blood](https://github.com/anomalyco/blood) as one native program: no web view, no JavaScript, no Rust. It reads and writes the same exports, and keeps a garden database of the same form in a folder of its own, `com.tilth.app.blood`, so it never opens the garden of the Tilth you have installed. What Tilth does is in `../CLAUDE.md`; how this half is laid out is in `ARCHITECTURE.md`.

Every screen and the desktop half are built. Nobody has used it on a real Windows PC or Mac yet, so keep your own garden in the Tauri app for now.

## Build and run

You need Blood 0.0.30 ([install](https://github.com/anomalyco/blood#install)).

| On | Also |
|---|---|
| macOS 15 or later | Xcode Command Line Tools 16.3 or later |
| Linux | Clang 19, a Vulkan driver, and the `-dev` packages that `../.github/workflows/blood.yml` installs |
| Windows (experimental in Blood) | LLVM, and Visual Studio Build Tools with the C++ workload |

From this folder, on macOS and Windows:

```bash
blood run app
```

On Linux the window is drawn through wgpu-native, which the script fetches once:

```bash
BLOOD_CC="$(sh tools/linux-wgpu.sh)" blood run app
```

## Test

```bash
blood test pkg/rules
```

The same for every folder in `pkg`, and for `app`. Most tests hold the port to numbers the original code gave (`tools/vectors`).

## What the other Tilth does and this one does not

- **macOS**: it needs macOS 15, where the other one runs from 13. GitHub tries it on macOS 26 only.
- **Linux**: no screen reader. Under X11, input methods such as IBus and Fcitx do not reach the text fields, so Chinese or Vietnamese cannot be typed with one. Names in those scripts show, import and sort as they should.
- **Dates** in Stats are typed as `YYYY-MM-DD` or picked from a small calendar of its own, not the system's.
- **Windows** is experimental in Blood itself.

These come from Blood 0.0.30 and its window library.

## Packages

Everything is in `packaging`, and the version comes from `app/package.blood` alone. Each package calls itself **Tilth (Blood)** and keeps its own garden, so it can be installed beside the other Tilth.

| On | Made by | What it is |
|---|---|---|
| Windows | `packaging\windows\pack.ps1 tilth.exe OUT` | An installer for one user, with no administrator. Uninstalling keeps the garden unless the box is ticked |
| macOS | `packaging/macos/pack.sh OUT tilth tilth-intel` | A disk image with one app for Apple silicon and Intel, macOS 15 or later |
| Linux | `packaging/linux/pack.sh tilth OUT` | A `.tar.gz` with `install.sh`, which also removes it. Offered as it is |

Build the program first: `blood build app --release -o tilth`, and for the Intel half of the Mac app the same with `--target x86_64-apple-darwin -o tilth-intel`.

GitHub makes all three on every run of `../.github/workflows/blood.yml`, keeps them 14 days on the run's page, and installs, uses, upgrades and removes each one (`try.ps1` and `try.sh` in the same folders; the Linux one may be run anywhere). Nothing is signed by a known maker yet: Windows warns at the first start, and macOS blocks it until you allow it in System Settings, Privacy & Security. With the secrets that `../docs/mac-release.md` lists, the Mac app is signed and notarized.

On a Mac, turn off launch at login in Settings before you drag Tilth (Blood) to the Trash.
