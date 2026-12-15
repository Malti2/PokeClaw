# PokeClaw 🌴

**OpenClaw-style personal AI agent, powered by Poke.** Terminal-first: you chat in the terminal, Poke does the work in the cloud and operates your machine through local tools.

No third-party LLMs — the brain is always Poke.

## What it does

- **Terminal chat (Ink TUI)** — ask anything, watch Poke work with live tool cards, approve sensitive actions with `1/2/3`, switch modes live with `/mode`
- **Native macOS Computer Use** — zero-dependency Swift helper (`native/macos/pokeclaw-mac.swift`) using `AXUIElement`, `CGEvent`, `AppKit`, and `ImageIO` (no `cliclick` needed):
  - `screenshot` — Retina-safe downscaled captures of full screen, specific app window, region, or display, plus **Set-of-Mark** `annotate: "true"` overlays (`[e1]`, `[e2]`, …)
  - `ui_snapshot` — fast native accessibility tree with `app` targeting, `query` search, `interactiveOnly` filter, focus/enabled/value state
  - `ui_click` / `ui_type` / `ui_hotkey` / `ui_scroll` / `ui_drag` / `ui_wait` — AXPress + native CGEvent clicks (left/right/middle, double/triple, modifiers, hover), full Unicode typing (äöüß, emojis), hotkeys (`cmd+space`, `cmd+c`, …), smooth drag & scroll, element waiting
  - `mac_apps` / `mac_windows` / `clipboard` — launch/focus/hide/quit apps, list/focus/move/resize/minimize windows, read/write clipboard
- **OpenClaw-style local workspace (specialized for Poke)** — `~/.config/pokeclaw/workspace/` with `MACHINE.md` (this Mac's paths/apps/setup), `POKECLAW.md` (local operating playbook), `MEMORY.md` + `memory/` (local machine & automation notes), accessed via `memory_read`, `memory_write`, `memory_search` — complements Poke's own cloud personality & memory without duplicating it
- **File & shell tools** — `read`, `write`, `edit`, `list`, `glob`, `grep`, `bash`, `webfetch`, `todo`
- **Skills** — OpenClaw-style `SKILL.md` folders in `~/.config/pokeclaw/skills/` (plus bundled `macos-computer-use` skill). Catalog injected into Poke's context; full instructions load on demand via `load_skill`
- **Doctor & Status** — `pokeclaw doctor` (and `/doctor` in TUI) checks Poke auth, workspace, native Swift helper, and macOS Accessibility & Screen Recording permissions
- **Poke tunnel** — local MCP server + reverse tunnel with auto-reconnect, so Poke reaches your Mac securely from terminal or phone

## Quick start (One-liner + Auto-Update)

**macOS / Linux:**
```sh
curl -fsSL https://raw.githubusercontent.com/Malti2/PokeClaw/main/scripts/install.sh | sh
```

**Windows (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/Malti2/PokeClaw/main/scripts/install.ps1 | iex
```

First start runs the onboarding: paste your Poke V2 API key (`poke.com/kitchen/api-keys`), then a one-time Poke account login (device flow) for the tunnel.

PokeClaw **auto-updates** on startup (rate-limited to every 6 hours, safe on dirty git trees), or run `pokeclaw update` anytime. Disable with `pokeclaw config set autoUpdate false` or `POKECLAW_NO_AUTO_UPDATE=1`.

## Config

`~/.config/pokeclaw/config.json`:

```json
{
  "permissionMode": "ask",
  "tools": { "screenshot": false },
  "skillsDirs": ["~/my-skills"],
  "disabledSkills": ["morning-briefing"]
}
```

`pokeclaw config set permissionMode auto` etc. (structured keys take JSON).

## Skills

Drop a folder with a `SKILL.md` into `~/.config/pokeclaw/skills/`:

```md
---
name: my-skill
description: One-liner for when to use this.
---

# instructions for Poke...
```

See `examples/skills/morning-briefing/SKILL.md`. `/skills` in the TUI lists installed skills.

## TUI & CLI commands

TUI: `/help` `/mode` `/doctor` `/memory` `/tools` `/skills` `/config` `/tunnel` `/clear` `/exit` — Enter sends, Alt+Enter newline, Esc aborts, Ctrl+C quits.

CLI: `pokeclaw doctor`, `pokeclaw status`, `pokeclaw tunnel`, `pokeclaw setup`, `pokeclaw --print "do X"`.

## How it works

`POST /inbound/api-message` (V2 API key) delivers your message to Poke; the answer comes back asynchronously as a `reply_to_terminal` tool call through the reverse tunnel (`PokeTunnel` + local MCP server). Tools sync every 30s; the tunnel auto-reconnects with backoff.

## PokeClaw Mobile (iOS)

Native SwiftUI iOS app in `ios/` — **100% powered by Poke**, with no Mac relay required:

- **Native Poke Protocol in Swift** — OAuth2 Device Flow (`poke login`), Yamux-over-WebSocket reverse tunnel (`PokeTunnel`), stateless MCP JSON-RPC 2.0 server, and Poke V2 Inbound API (`reply_to_mobile`).
- **Full iPhone Control (33+ MCP tools)** — Calendar & Reminders (`EventKit`), Contacts, Apple Health (read & log nutrition/water/weight), GPS Location & Apple Maps (`CoreLocation`/`MapKit`), HomeKit (accessories & scenes), Bluetooth BLE scan, Photos & on-device Vision OCR, Clipboard, local Notifications/Timers, Device controls (battery, storage, screen brightness, flashlight, haptics, TTS), built-in `WKWebView` Browser Automation (`ios_browser_open`/`snapshot`/`eval`), App deep-links (`ios_open_url`), and **Apple Shortcuts (`ios_run_shortcut`)** for system-wide iOS automation.
- **Mobile UX** — native chat with live Tool Cards, Voice Dictation, Photo attachment with on-device Vision OCR, granular Permission Modes (`Ask`/`Auto`/`Read-only`) + per-category capability toggles, local PokeClaw Mobile Workspace (`MACHINE.md`, `POKECLAW.md`, `MEMORY.md`, `memory/`), iOS Permissions Doctor, and Siri / Action Button `AppIntents`.

```sh
open ios/PokeClawMobile.xcodeproj
# or regenerate the Xcode project from ios/project.yml:
cd ios && xcodegen generate
```

## Dev

```sh
bun test        # 54 tests
bun run typecheck
```
