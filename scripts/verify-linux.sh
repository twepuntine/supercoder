#!/usr/bin/env bash
# Install and run supercoder on a clean Ubuntu 24.04 container that has Node 24 and nothing else:
# no Python, no compiler. Verifies the committed tree (HEAD), not uncommitted edits.
# Usage: scripts/verify-linux.sh [linux/arm64|linux/amd64]      (needs Docker)
set -euo pipefail

PLATFORM="${1:-linux/arm64}"
ROOT="$(git -C "$(dirname "$0")/.." rev-parse --show-toplevel)"

# The tree goes in over stdin rather than a bind mount: container VMs on macOS only share some host folders.
git -C "$ROOT" archive HEAD | docker run --rm -i --platform "$PLATFORM" ubuntu:24.04 bash -euo pipefail -c '
mkdir /build && tar -x -C /build
[ -f /build/package-lock.json ] || { echo "FAIL: source tree did not arrive"; exit 1; }
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null
apt-get install -y -qq curl ca-certificates xz-utils >/dev/null 2>&1

case "$(uname -m)" in aarch64) NA=arm64 ;; x86_64) NA=x64 ;; *) echo "unsupported arch $(uname -m)"; exit 1 ;; esac
V=$(curl -fsSL https://nodejs.org/dist/index.tab | awk -F"\t" "NR>1 && \$1 ~ /^v24\\./ {print \$1; exit}")
curl -fsSL "https://nodejs.org/dist/$V/node-$V-linux-$NA.tar.xz" | tar -xJ -C /usr/local --strip-components=1
echo "== node $(node -v), npm $(npm -v), $NA"

for tool in python3 python make g++ gcc cc; do
  if command -v "$tool" >/dev/null; then echo "FAIL: $tool is present, so this is not a clean host"; exit 1; fi
done
echo "== no python or compiler on this host"

cd /build
npm ci --no-audit --no-fund >/dev/null
npm run build >/dev/null
VERSION=$(node -p "require(\"./package.json\").version")
TARBALL="/build/$(npm pack --silent | tail -1)"

echo "== global install as root"
npm install -g --no-audit --no-fund "$TARBALL" >/dev/null
[ "$(supercoder --version)" = "$VERSION" ] || { echo "FAIL: root install reports $(supercoder --version)"; exit 1; }

echo "== global install as a normal user, install scripts off"
useradd -m tester
chmod a+r "$TARBALL"
su tester -s /bin/bash -c "
  set -euo pipefail
  npm config set prefix ~/.npm-global
  npm install -g --ignore-scripts --no-audit --no-fund $TARBALL >/dev/null
  [ \"\$(~/.npm-global/bin/supercoder --version)\" = \"$VERSION\" ] || { echo FAIL: user install version; exit 1; }
  cd ~/.npm-global/lib/node_modules/supercoder-cli
  node -e \"
    const pty = require(\\\"node-pty\\\");
    let out = \\\"\\\";
    const p = pty.spawn(\\\"/bin/echo\\\", [\\\"pty-ok\\\"], { cols: 80, rows: 24 });
    p.onData((d) => (out += d));
    p.onExit(({ exitCode }) => {
      if (exitCode !== 0 || !out.includes(\\\"pty-ok\\\")) { console.error(\\\"FAIL: pty spawn\\\", exitCode, JSON.stringify(out)); process.exit(1); }
      console.log(\\\"   pty spawn ok\\\");
    });
  \"
"

echo "== test suite"
npm test 2>&1 | tail -6

echo "VERIFY-LINUX OK $NA"
'
