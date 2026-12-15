---
name: macos-computer-use
description: Operate macOS apps reliably using PokeClaw's native accessibility tree, Set-of-Mark screenshots, hotkeys, and window management. Load before doing multi-step macOS GUI tasks.
---

# macOS Computer Use Playbook

Use this workflow whenever controlling macOS GUI apps through PokeClaw:

## 1. Choose the right layer
- If a task can be done cleanly via `bash`, `read`, `write`, `edit`, or `open` (`mac_apps` with `action: "open"`), do that instead of clicking through menus.
- For GUI automation, combine **Accessibility Tree** (`ui_snapshot`) + **Set-of-Mark Vision** (`screenshot` with `annotate: "true"`).

## 2. Step-by-step GUI loop
1. **Focus or launch the app**: call `mac_apps` (`action: "activate"`, `target: "Safari"`) — never waste steps opening Spotlight unless specifically needed.
2. **See the UI**:
   - Fast & low-token: `ui_snapshot(interactiveOnly: "true")` or `ui_snapshot(query: "Send")`
   - Visual + clickable IDs together: `screenshot(annotate: "true")` (or `screenshot(app: "Safari", annotate: "true")` for just that window). This draws `[e1]`, `[e2]`, … directly on clickable elements and remembers their IDs for `ui_click`.
3. **Act precisely**:
   - Click: `ui_click(target: "e12")` (supports `button: "right"`, `clicks: 2`, `modifiers: "cmd"`, `hover: "true"`).
   - Type: `ui_type(target: "e5", text: "Hallo München!", clear: "true", submit: "true")` — handles German umlauts, emojis, and multiline text natively.
   - Shortcuts: `ui_hotkey(keys: "cmd+l")`, `ui_hotkey(keys: "cmd+c")`, `ui_hotkey(keys: "escape")`.
   - Scroll: `ui_scroll(direction: "down", amount: 400, target: "e8")`.
   - Drag: `ui_drag(from: "e4", to: "e9")`.
   - Clipboard: `clipboard(action: "read")` / `clipboard(action: "write", text: "...")`.
4. **Wait cleanly**: after launching an app, loading a page, or submitting a dialog, call `ui_wait(query: "Expected Label")` or `ui_wait(ms: 800)`.
5. **Verify**: take a quick `ui_snapshot` or `screenshot` to confirm the action succeeded before replying to the user.

## 3. Window layout tips
- Use `mac_windows(action: "list")` to inspect window IDs and bounds.
- Use `mac_windows(action: "move", app: "...", x: 0, y: 25)` or `action: "resize"` to arrange windows cleanly.
