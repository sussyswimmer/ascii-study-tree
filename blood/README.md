# Tilth in Blood

The same study garden as the app in `../src` and `../src-tauri`, written in [Blood](https://github.com/anomalyco/blood) as one native program: no web view, no JavaScript, no Rust. It reads and writes the same exports, and keeps a garden database of the same form in a folder of its own, `com.tilth.app.blood`, so it never opens the garden of the Tilth you have installed. What Tilth does is in `../CLAUDE.md`; how this half is laid out is in `ARCHITECTURE.md`.

It is not finished. Use the Tauri app for your own garden until it is.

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
