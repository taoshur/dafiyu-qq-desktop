# Third-Party Notices

## Scope of the project license

The root [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) applies only to
original Dafiyu material for which the project has the right to grant that
license. It does not relicense upstream QQ Bridge code, third-party software,
runtimes, models, recordings or artwork. Their existing notices and terms
continue to apply. A grant for the project's own code does not authorize
commercial distribution of the bundled SnowLuma runtime.

The license text comes from [the-shop/mitnc](https://github.com/the-shop/mitnc/blob/c60939f0d38bcd3368c16680de33d2cf96adb87a/LICENSE)
with the project's copyright notice. The published [v1.3.0 snapshot](https://github.com/taoshur/dafiyu-qq-desktop/blob/v1.3.0/LICENSE)
retains its original license.

## qq-bridge

This project is a derivative work /二次创作 based on:

- **qq-bridge**: https://github.com/Derpyu520/qq-bridge
- Copyright (c) 2026 Derpyu520 and qq-bridge / QSH contributors
- License: MIT (upstream `LICENSE`)

The upstream MIT notice is reproduced below:

```text
MIT License

Copyright (c) 2026 Derpyu520 and qq-bridge / QSH contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

Upstream also lists third-party components (DSH, `@snowluma/*`, SnowLuma,
MCP SDK, etc.) that are **not** covered by qq-bridge's MIT license. Read the
upstream `LICENSE` and the respective projects' licenses before use.

## SnowLuma

- Upstream: https://github.com/SnowLuma/SnowLuma
- License: https://github.com/SnowLuma/SnowLuma/blob/main/LICENSE
- EULA: https://github.com/SnowLuma/SnowLuma/blob/main/EULA.md
- This repository does **not** commit SnowLuma source or native binaries to Git.
- The Windows installer produced from this repository includes the unmodified official SnowLuma runtime for first-run deployment. The project owner states that separate written permission from SnowLumaDevs has been obtained for distributing this bundled, unmodified runtime.
- SnowLumaDevs granted written permission on 2026-10-29 for this project to:
  - publish publicly on a non-commercial basis;
  - let users actively start/stop their own unmodified official SnowLuma installation;
  - embed access to the local SnowLuma WebUI;
  - **supplemental permission**: after the user actively confirms and accepts
    LICENSE/EULA, automatically download the unmodified complete official
    release from the official SnowLuma channel and perform local installation
    and basic configuration.
  - The project separately obtained written permission from SnowLumaDevs to
    distribute the unmodified runtime bundled in the installer.
- The permissions listed above summarize historical correspondence. The
  scope of the project's permissions is governed by its written agreements
  with SnowLumaDevs. SnowLuma retains its own LICENSE/EULA.
- The current installer includes a SnowLuma runtime under the separate
  written permission described above; retain SnowLumaDevs attribution,
  official links, and the complete LICENSE/EULA.

## Bilibili MCP

- Upstream: https://github.com/adoresever/bilibili-mcp
- Copyright (c) 2026 AGI_Ananas
- License: MIT (full text is bundled at
  `vendor/qq-bridge/tools/bilibili-mcp/LICENSE`)
- The vendored server is used only for local Bilibili browsing and activity
  logging; Bilibili account credentials remain local and are never uploaded by
  this project.

## DeepSeek Harness (DSH)

- Upstream: https://github.com/deepseek-ai/deepseek-harness
- The default integration uses a separately installed desktop application.
- Optional 4.13.0 builds include a customized Web runtime from
  `@deepseek-ai/dsh` 0.2.2-rc.5. The packer selects the QQ preset, removes
  unused plugins and adapts the Web app configuration. The manager starts
  this runtime with its bundled Node executable.
- See `resources/harness/LICENSE-DSH` for the upstream license,
  `resources/harness/components.json` for package versions and sources,
  and the license files in the corresponding package directories.
  The exact dependencies are locked in `rust-manager/harness/package-lock.json`.

## Windows Rust manager

The 2.1.0 standard installer contains the Rust/Tauri desktop application and
a separate native Node module for QQ Bridge. The module interoperates with the
official SnowLuma 2.4.0 runtime through its supported interfaces. SnowLuma
itself is distributed unmodified. Rust dependency versions are recorded in
rust-manager/Cargo.lock and rust-manager/core/Cargo.lock. Node package versions
are recorded in vendor/qq-bridge/package-lock.json. The standard installer
uses the Microsoft WebView2 Bootstrapper and offers an optional download of
DeepSeek Harness. Neither the full WebView2 runtime nor DSH is embedded in it.

## Legacy development tools (Electron / electron-builder)

- Electron: MIT
- electron-builder: MIT
- See `node_modules` package licenses for transitive dependencies.

## Artwork

`deepseek-chan.png`, `src/renderer/assets/deepseek-chan.png`, and
`build/icon.ico` use the Dafiyu project character artwork. The project owner
states that this artwork is publicly usable for this project and does not
infringe third-party rights. They are not covered by the source-code license;
downstream users should not assume a separate right to reuse the character in
unrelated products.

## Optional singing engine dependencies

The optional Windows singing integration loads [Seed-VC](https://github.com/Plachtaa/seed-vc) from a separate installation. Its upstream repository contains the GNU GPL version 3 license. This distribution omits that repository, its checkpoints, third-party separation binaries, model weights and voice references. See the upstream projects for their own licenses and terms. See [setup instructions](engines/singing/README.md) for the tested integration point.
