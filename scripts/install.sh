#!/bin/sh
# One-liner PokeClaw Desktop installer for macOS and Linux:
#   curl -fsSL https://raw.githubusercontent.com/Malti2/PokeClaw/main/scripts/install.sh | sh
#
# Installs Bun and git if missing, clones/updates PokeClaw into ~/pokeclaw,
# installs dependencies, links `pokeclaw` onto PATH (and ~/.zshrc / ~/.bashrc),
# and launches PokeClaw with automatic updates enabled.
set -eu

REPO_URL="https://github.com/Malti2/PokeClaw.git"
DEST="${POKECLAW_DIR:-$HOME/pokeclaw}"

have() { command -v "$1" >/dev/null 2>&1; }

echo "== PokeClaw Desktop Installer =="

# 1. Bun
if ! have bun; then
  echo "Installing Bun..."
  TMP_INSTALL="$(mktemp /tmp/bun-install.XXXXXX.sh)"
  curl -fsSL "https://bun.sh/install" -o "$TMP_INSTALL"
  sh "$TMP_INSTALL"
  rm -f "$TMP_INSTALL"
  export BUN_INSTALL="$HOME/.bun"
  export PATH="$BUN_INSTALL/bin:$PATH"
fi
if ! have bun; then
  echo "Bun installation failed. See https://bun.sh" >&2
  exit 1
fi
echo "Bun: $(bun --version)"

bun_version="$(bun --version)"
bun_major="${bun_version%%.*}"
bun_minor_tmp="${bun_version#*.}"
bun_minor="${bun_minor_tmp%%.*}"
if [ "$bun_major" -lt 1 ] || { [ "$bun_major" -eq 1 ] && [ "$bun_minor" -lt 4 ]; }; then
  echo "Upgrading Bun to 1.4+..."
  bun upgrade
  export BUN_INSTALL="$HOME/.bun"
  export PATH="$BUN_INSTALL/bin:$PATH"
  echo "Bun: $(bun --version)"
fi

# 2. git
if ! have git; then
  echo "Installing git..."
  OS="$(uname -s)"
  if [ "$OS" = "Darwin" ]; then
    if have brew; then
      brew install git
    else
      echo "Opening Apple's Command Line Tools installer..."
      xcode-select --install || true
      tries=0
      while ! have git && [ "$tries" -lt 60 ]; do
        sleep 10
        tries=$((tries + 1))
      done
    fi
  else
    if have apt-get; then
      sudo apt-get update && sudo apt-get install -y git
    elif have dnf; then
      sudo dnf install -y git
    elif have pacman; then
      sudo pacman -S --noconfirm git
    elif have zypper; then
      sudo zypper install -y git
    elif have apk; then
      sudo apk add git
    else
      echo "No supported package manager found. Install git manually and re-run." >&2
      exit 1
    fi
  fi
fi
if ! have git; then
  echo "git is still not available. Install it manually and re-run." >&2
  exit 1
fi
echo "git: $(git --version)"

# 3. Clone or update
if [ -d "$DEST/.git" ]; then
  echo "Updating existing checkout in $DEST ..."
  if git -C "$DEST" pull --ff-only; then
    :
  elif [ -n "$(git -C "$DEST" status --porcelain)" ]; then
    echo "ERROR: cannot update $DEST — local changes would be overwritten." >&2
    echo "Run: git -C \"$DEST\" stash -u  and re-run the installer." >&2
    exit 1
  else
    echo "WARNING: 'git pull' failed (offline?). Continuing with existing checkout." >&2
  fi
elif [ ! -e "$DEST" ]; then
  echo "Cloning PokeClaw to $DEST ..."
  git clone "$REPO_URL" "$DEST"
else
  echo "$DEST exists but is not a git checkout. Move it aside and re-run." >&2
  exit 1
fi

# Normalize DEST to an absolute path so the launcher works from any cwd.
DEST="$(cd "$DEST" && pwd)"

# 4. Dependencies
echo "Installing dependencies..."
(cd "$DEST" && bun install)
git -C "$DEST" checkout -- bun.lock 2>/dev/null || true

# 5. Launcher on PATH + shell profile persistence
echo "Linking pokeclaw binary..."
(cd "$DEST" && bun link >/dev/null 2>&1 || true)
mkdir -p "$HOME/.bun/bin"
rm -f "$HOME/.bun/bin/pokeclaw"
printf '#!/bin/sh\nexec bun "%s/src/main.tsx" "$@"\n' "$DEST" > "$HOME/.bun/bin/pokeclaw"
chmod +x "$HOME/.bun/bin/pokeclaw"

PATH_LINE='export PATH="$HOME/.bun/bin:$PATH"'
for rc in "$HOME/.zshrc" "$HOME/.bashrc"; do
  if [ -f "$rc" ] && ! grep -Fq '.bun/bin' "$rc"; then
    printf '\n# PokeClaw / Bun\n%s\n' "$PATH_LINE" >> "$rc"
  fi
done
export PATH="$HOME/.bun/bin:$PATH"

# 6. Pre-warm native macOS Computer Use helper (optional, non-fatal)
if [ "$(uname -s)" = "Darwin" ] && have swiftc && [ -f "$DEST/native/macos/pokeclaw-mac.swift" ]; then
  echo "Building native macOS Computer Use helper..."
  mkdir -p "$HOME/.config/pokeclaw/bin"
  swiftc -O "$DEST/native/macos/pokeclaw-mac.swift" -o "$HOME/.config/pokeclaw/bin/pokeclaw-mac" 2>/dev/null || true
fi

echo ""
echo "PokeClaw installed! (Auto-updates on startup, or run 'pokeclaw update' anytime.)"
if [ -n "${POKECLAW_NO_LAUNCH:-}" ]; then
  echo "Run: pokeclaw"
  exit 0
fi

# When invoked via `curl ... | sh`, stdin is the pipe — reattach /dev/tty if available.
if [ -r /dev/tty ] && [ -t 1 ]; then
  echo "Starting PokeClaw..."
  exec pokeclaw </dev/tty
else
  echo "Run: pokeclaw"
fi
