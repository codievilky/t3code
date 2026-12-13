#!/bin/bash
set -euo pipefail

case "${1:-}" in
  --help|-h)
    printf '%s\n' '用法：双击本脚本，或者在终端运行。' \
      '默认：测试并安装当前提交，不拉取官方更新。' \
      '--sync：仅拉取并合并官方 main，保留本地补丁，不构建、不安装。' \
      '--check：仅检查官方 main 的更新。' \
      '--cleanup：清理打包产物和历史备份，保留最近一份回退备份。' \
      '--rebuild：重新打包并安装当前提交，不同步官方 main。' \
      '--build-only：测试并打包当前提交，不拉取、不安装。'
    exit 0
    ;;
  --sync|--check|--cleanup|--rebuild|--build-only|'') mode="${1:-install}" ;;
  *) printf '未知选项：%s\n' "$1" >&2; exit 2 ;;
esac
if [ "$#" -gt 1 ]; then printf '%s\n' '一次只能使用一个选项。' >&2; exit 2; fi

fail() { printf '%s\n' "$*" >&2; exit 1; }
case "$(uname -s):$(uname -m)" in
  Darwin:arm64) arch=arm64; rust_host=aarch64-apple-darwin ;;
  Darwin:x86_64) arch=x64; rust_host=x86_64-apple-darwin ;;
  *) fail '这个脚本用于 macOS 的 T3 Nightly。' ;;
esac
repo=$(cd "$(dirname "$0")/.." && pwd -P)
cd "$repo"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
branch=local/antigravity-quota
upstream=refs/remotes/origin/main
case "$(git remote get-url origin)" in
  git@github.com:pingdotgg/t3code.git|https://github.com/pingdotgg/t3code.git|https://github.com/pingdotgg/t3code) ;;
  *) fail 'origin 不是预期的官方 T3 Code 仓库。' ;;
esac

if [ "$mode" != --check ]; then
  [ "$(git branch --show-current)" = "$branch" ] || fail "请从 $branch 分支运行。"
  if [ "$mode" != --cleanup ]; then
    [ -z "$(git status --porcelain)" ] || fail '仓库有未提交的改动，请先保存。'
    [ ! -f "$(git rev-parse --git-path MERGE_HEAD)" ] || fail 'Git 合并尚未完成，请先处理。'
  fi
fi

fetch_upstream() {
  git fetch --no-tags origin "refs/heads/main:$upstream"
  upstream_commit=$(git rev-parse "$upstream^{commit}")
  upstream_short=$(git rev-parse --short "$upstream_commit")
  printf '官方 main：%s\n' "$upstream_short"
}

if [ "$mode" = --check ]; then
  fetch_upstream
  printf '待同步的官方提交：%s\n' "$(git rev-list --count "$branch..$upstream_commit")"
  exit 0
fi

support="$HOME/Library/Application Support/T3 Code Local Builds"
cache="$HOME/Library/Caches/T3 Code Local Builds"
installed='/Applications/T3 Code (Nightly).app'
mkdir -p "$support" "$cache"
lock="$cache/update.lock"
mkdir "$lock" || fail '另一个 T3 更新正在运行。'
scratch=''
cleanup() {
  if [ -n "$scratch" ]; then rm -rf "$scratch"; fi
  rmdir "$lock"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
scratch=$(mktemp -d /private/tmp/t3-local-update.XXXXXX)

prune_old_versions() {
  /usr/bin/python3 - "$repo/release/local-updates" "$support/Backups" "$installed" <<'CLEANUP_PYTHON'
import plistlib
import re
import shutil
import subprocess
import sys
from pathlib import Path

builds, backups, installed = map(Path, sys.argv[1:])
version_pattern = r'\d+\.\d+\.\d+-nightly\.\d{8}\.\d+'

def app_version(app):
    try:
        info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
        version = info.get('CFBundleShortVersionString', '')
        if info.get('CFBundleIdentifier') == 'com.t3tools.t3code' and re.fullmatch(version_pattern, version):
            return version
    except (OSError, ValueError, plistlib.InvalidFileException):
        pass
    return None

if app_version(installed) is None:
    raise SystemExit('无法确认当前安装版本，未清理历史产物。')

def candidates(root, pattern):
    if root.is_symlink():
        raise SystemExit(f'清理目录是符号链接，已停止：{root}')
    return [(entry, match) for entry in root.iterdir()
            if not entry.is_symlink() and entry.is_dir()
            and (match := re.fullmatch(pattern, entry.name))] if root.exists() else []

build_entries = candidates(builds, version_pattern)
backup_entries = [(entry, match) for entry, match in candidates(
    backups, rf'T3 Code \(Nightly\) - ({version_pattern}) - (\d{{8}}-\d{{6}}(?:-\d{{6}})?)\.app'
) if app_version(entry) == match[1]]
keep = set()
if backup_entries:
    keep.add(max(backup_entries, key=lambda item: item[1][2])[0])
running = subprocess.check_output(['/bin/ps', '-axo', 'comm='], text=True).splitlines()
removed = 0
for entry, _ in build_entries + backup_entries:
    if entry in keep or any(command.startswith(str(entry.resolve()) + '/') for command in running):
        continue
    shutil.rmtree(entry)
    removed += 1
    print(f'已清理：{entry}', flush=True)
print(f'历史产物清理完成：删除 {removed} 项，保留安装版和最近一份回退备份。', flush=True)
CLEANUP_PYTHON
}

if [ "$mode" = --cleanup ]; then
  prune_old_versions
  exit 0
fi

if [ "$mode" = --sync ]; then
  fetch_upstream
  if ! git merge-base --is-ancestor "$upstream_commit" HEAD; then
    if ! git merge --no-edit --no-autostash -m "chore: merge upstream main ($upstream_short)" "$upstream_commit"; then
      if [ -f "$(git rev-parse --git-path MERGE_HEAD)" ]; then
        git merge --abort
      fi
      fail '官方更新和本地补丁存在冲突，原分支及已安装 App 保持原样。请交给 Agent 解决后再安装。'
    fi
  fi
  printf '已同步官方 main %s，保留本地补丁；尚未构建或安装。\n' "$upstream_short"
  printf '%s\n' '检查通过后直接运行本脚本安装；默认安装不会再次拉取官方更新。'
  exit 0
fi

commit=$(git rev-parse HEAD)
printf '构建当前提交：%s（不拉取官方更新）。\n' "$(git rev-parse --short "$commit")"
record="$support/installed-source"
signing_helper="$repo/scripts/lib/sign-local-t3.sh"
signing_identity=$(/bin/bash "$signing_helper" --identity "$support/apple-signing-identity")
installed_version=$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$installed/Contents/Info.plist" 2>/dev/null || true)
if [ "$mode" = install ] && [ -n "$installed_version" ] && [ -f "$record" ]; then
  if [ "$(cat "$record")" = "$commit $installed_version" ] &&
    /usr/bin/codesign --verify --test-requirement "=certificate leaf = H\"$signing_identity\"" "$installed" 2>/dev/null; then
    printf '当前已安装最新本地构建 %s。\n' "$installed_version"
    prune_old_versions
    exit 0
  fi
fi

node_version=$(node -p 'require("./package.json").engines.node')
pnpm_version=$(node -p 'require("./package.json").packageManager.match(/^pnpm@([\d.]+)/)[1]')
tools="$cache/node-$node_version-pnpm-$pnpm_version"
if [ ! -x "$tools/node_modules/.bin/node" ] || [ ! -x "$tools/node_modules/.bin/pnpm" ]; then
  npm install --prefix "$tools" --no-audit --no-fund "node@$node_version" "pnpm@$pnpm_version"
fi
export PATH="$tools/node_modules/.bin:$repo/node_modules/.bin:$PATH"
if [ ! -e .env ] && [ ! -e .env.local ]; then
  cp -n .env.example .env
fi
node --input-type=module - <<'NODE'
import { loadRepoEnv } from './scripts/lib/public-config.ts';

const config = loadRepoEnv();
const required = [
  'T3CODE_CLERK_PUBLISHABLE_KEY',
  'T3CODE_CLERK_JWT_TEMPLATE',
  'T3CODE_RELAY_URL',
];
const missing = required.filter((key) => !config[key]?.trim());
if (missing.length > 0) {
  console.error(`T3 Connect 构建配置缺失：${missing.join(', ')}。请参考 .env.example 补齐。`);
  process.exitCode = 1;
}
NODE
pnpm install --frozen-lockfile
vp test run apps/server/src/provider/antigravityUsageLimits.test.ts apps/server/src/provider/AntigravityProvider.test.ts

export CARGO_HOME="$cache/rust/cargo"
export RUSTUP_HOME="$cache/rust/rustup"
if [ ! -x "$CARGO_HOME/bin/rustup" ]; then
  curl --fail --location --retry 2 --proto '=https' --proto-redir '=https' \
    "https://static.rust-lang.org/rustup/dist/$rust_host/rustup-init" -o "$scratch/rustup-init"
  chmod 700 "$scratch/rustup-init"
  "$scratch/rustup-init" -y --profile minimal --default-toolchain stable --no-modify-path
else
  "$CARGO_HOME/bin/rustup" update stable --no-self-update
fi
export PATH="$CARGO_HOME/bin:$PATH"
base_version=$(node - "$installed_version" <<'NODE'
const versions = [require("./apps/desktop/package.json").version, process.argv[2]]
  .map((version) => version.split("-")[0])
  .filter((version) => /^\d+\.\d+\.\d+$/.test(version));
console.log(versions.sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1));
NODE
)
version="$base_version-nightly.$(date +%Y%m%d).$(date +%s)"
output="$repo/release/local-updates/$version"
node scripts/build-desktop-artifact.ts --platform mac --arch "$arch" --target dir \
  --build-version "$version" --output-dir "$output"
built="$output/mac-$arch/T3 Code (Nightly).app"
/bin/bash "$signing_helper" "$built" "$signing_identity"
if [ "$mode" = --build-only ]; then printf '本地构建：%s\n' "$built"; exit 0; fi

cat > "$scratch/quit-t3.swift" <<'SWIFT'
import AppKit
import Foundation

let installed = URL(fileURLWithPath: CommandLine.arguments[1]).resolvingSymlinksInPath()
let applications = NSRunningApplication.runningApplications(withBundleIdentifier: "com.t3tools.t3code")
guard applications.allSatisfy({ $0.bundleURL?.resolvingSymlinksInPath() == installed }) else {
    fputs("另一个路径下的 T3 正在运行，请先退出该副本。\n", stderr)
    exit(1)
}
for app in applications {
    guard app.terminate() else {
        fputs("T3 拒绝了正常退出请求。\n", stderr)
        exit(1)
    }
    print(app.processIdentifier)
}
SWIFT
swiftc "$scratch/quit-t3.swift" -o "$scratch/quit-t3"

/usr/bin/python3 - "$built" "$installed" "$support" "$scratch/quit-t3" "$commit" "$version" <<'PYTHON'
import json
import plistlib
import subprocess
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path

built, installed, support, quit_app = map(Path, sys.argv[1:5])
commit, version = sys.argv[5:]
runtime = Path.home() / '.t3/userdata/server-runtime.json'

def details(bundle):
    return plistlib.loads((bundle / 'Contents/Info.plist').read_bytes())

def executable(pid):
    return subprocess.run(['/bin/ps', '-ww', '-p', str(pid), '-o', 'comm='],
                          capture_output=True, text=True).stdout.strip()

def backend():
    try:
        state = json.loads(runtime.read_bytes())
        return int(state['pid']), state.get('serverVersion')
    except (OSError, KeyError, TypeError, ValueError):
        return None, None

def wait_for(predicate, seconds, failure):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        if predicate():
            return
        time.sleep(0.5)
    raise SystemExit(failure)

expected_id = 'com.t3tools.t3code'
candidate = details(built)
assert candidate['CFBundleIdentifier'] == expected_id
assert candidate['CFBundleShortVersionString'] == version
installed_exe = str(installed / 'Contents/MacOS' / candidate['CFBundleExecutable'])
old = details(installed) if installed.exists() else None
assert old is None or old['CFBundleIdentifier'] == expected_id
old_backend, _ = backend()
if old_backend and executable(old_backend) not in ('', installed_exe):
    raise SystemExit('另一个 T3 后端正在运行，请先退出该副本。')

with tempfile.TemporaryDirectory(prefix='.t3-local-update-', dir=installed.parent) as staging:
    staged = Path(staging) / installed.name
    subprocess.run(['/usr/bin/ditto', str(built), str(staged)], check=True)
    subprocess.run(['/usr/bin/codesign', '--verify', str(staged)], check=True)
    stopped = subprocess.check_output([str(quit_app), str(installed)], text=True).split()
    if old_backend:
        stopped.append(str(old_backend))
    wait_for(lambda: all(executable(pid) != installed_exe for pid in stopped),
             30, '旧 T3 尚未退出，已安装的 App 未被替换。')
    backup = None
    if old:
        backups = support / 'Backups'
        backups.mkdir(mode=0o700, exist_ok=True)
        stamp = datetime.now().strftime('%Y%m%d-%H%M%S-%f')
        backup = backups / f"T3 Code (Nightly) - {old['CFBundleShortVersionString']} - {stamp}.app"
        installed.rename(backup)
    try:
        staged.rename(installed)
    except OSError:
        if backup is not None:
            backup.rename(installed)
        raise

if backup is not None:
    print(f'原版备份：{backup}', flush=True)
print(f'已安装 {version}，正在启动新版后端。', flush=True)
subprocess.run(['/usr/bin/open', '-n', str(installed)], check=True)
def running_new_backend():
    pid, backend_version = backend()
    return (pid is not None and pid != old_backend and backend_version == version
            and executable(pid) == installed_exe)

wait_for(running_new_backend, 120, '已安装新版，但 120 秒内未确认后端就绪。请检查 T3 日志。')
record = support / 'installed-source'
temporary = record.with_suffix('.tmp')
temporary.write_text(f'{commit} {version}\n')
temporary.replace(record)
print(f'T3 已更新并启动：{version}', flush=True)
PYTHON
prune_old_versions
