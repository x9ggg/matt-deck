#!/bin/sh
# One-click POSIX installer for Matt Deck on Codex (ADR-0008).
# Downloads a zero-dependency GitHub Release archive, verifies SHA-256 and tar
# integrity, deploys atomically to ~/.matt-deck/plugin, releases the directory
# lock, and then runs `node ~/.matt-deck/plugin/cli/codex.ts install`.
set -eu

if [ "$#" -gt 0 ]; then
  if [ "$#" -eq 1 ] && { [ "$1" = "--help" ] || [ "$1" = "-h" ]; }; then
    cat <<'EOF'
Usage: sh scripts/install-codex.sh

环境变量：
  MATT_DECK_RELEASE_BASE_URL  发布源基址（默认 https://github.com/x9ggg/matt-deck；除本机回环测试外必须为 HTTPS）
  MATT_DECK_VERSION           可选，显式钉选版本（v<semver> 或 <semver>）
EOF
    exit 0
  fi
  printf '参数错误：install-codex.sh 不接受额外参数（可用环境变量 MATT_DECK_VERSION / MATT_DECK_RELEASE_BASE_URL）。\n' >&2
  exit 2
fi

# 1. Verify Node.js >= 22.18 (or 23.x >= 23.6, or >= 24) and required tools before network calls.
if ! command -v node >/dev/null 2>&1; then
  printf '未检测到 node。Matt Deck 需要 Node.js >= 22.18（23.x 需 >= 23.6，或 >= 24）。\n' >&2
  exit 1
fi

if ! command -v awk >/dev/null 2>&1; then
  printf '缺少必需命令：awk\n' >&2
  exit 1
fi

NODE_RAW=$(node -v 2>/dev/null || printf '')
NODE_STRIPPED="${NODE_RAW#v}"
NODE_MAJOR=$(printf '%s' "$NODE_STRIPPED" | awk -F. '{print $1}')
NODE_MINOR=$(printf '%s' "$NODE_STRIPPED" | awk -F. '{print $2}')

NODE_OK=0
case "$NODE_MAJOR" in
  ''|*[!0-9]*) NODE_OK=0 ;;
  *)
    case "$NODE_MINOR" in
      ''|*[!0-9]*) NODE_OK=0 ;;
      *)
        if [ "$NODE_MAJOR" -ge 24 ]; then
          NODE_OK=1
        elif [ "$NODE_MAJOR" -eq 23 ] && [ "$NODE_MINOR" -ge 6 ]; then
          NODE_OK=1
        elif [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -ge 18 ]; then
          NODE_OK=1
        fi
        ;;
    esac
    ;;
esac

if [ "$NODE_OK" != "1" ]; then
  printf '当前 Node.js 版本（%s）不满足要求：需要 Node >= 22.18（23.x 需 >= 23.6，或 >= 24）。\n' "${NODE_RAW:-未知}" >&2
  exit 1
fi

for REQ_CMD in curl tar; do
  if ! command -v "$REQ_CMD" >/dev/null 2>&1; then
    printf '缺少必需命令：%s\n' "$REQ_CMD" >&2
    exit 1
  fi
done

if command -v shasum >/dev/null 2>&1; then
  SHA256_CMD="shasum"
elif command -v sha256sum >/dev/null 2>&1; then
  SHA256_CMD="sha256sum"
else
  printf '缺少必需命令：shasum（或 sha256sum）\n' >&2
  exit 1
fi

# 2. Validate MATT_DECK_RELEASE_BASE_URL and optional MATT_DECK_VERSION before touching disk or network.
BASE_URL_RAW="${MATT_DECK_RELEASE_BASE_URL:-https://github.com/x9ggg/matt-deck}"
PINNED_RAW="${MATT_DECK_VERSION:-}"

URL_CHECK_OUT=$(
  DECK_ARG_BASE_URL="$BASE_URL_RAW" node -e '
    const raw = process.env.DECK_ARG_BASE_URL || "";
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      console.error("无效的 MATT_DECK_RELEASE_BASE_URL：" + raw);
      process.exit(1);
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      console.error("MATT_DECK_RELEASE_BASE_URL 不允许包含凭据、查询参数或片段：" + raw);
      process.exit(1);
    }
    const host = parsed.hostname;
    const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
    if (parsed.protocol === "https:") {
      console.log(parsed.toString().replace(/\/+$/, "") + "\n0");
    } else if (parsed.protocol === "http:" && isLoopback) {
      console.log(parsed.toString().replace(/\/+$/, "") + "\n1");
    } else {
      console.error("拒绝非 HTTPS 发布源（仅本机回环测试允许 HTTP）：" + raw);
      process.exit(1);
    }
  '
)
BASE_URL=$(printf '%s\n' "$URL_CHECK_OUT" | awk 'NR==1{print}')
IS_LOOPBACK_HTTP=$(printf '%s\n' "$URL_CHECK_OUT" | awk 'NR==2{print}')

TARGET_VERSION=""
if [ -n "$PINNED_RAW" ]; then
  TARGET_VERSION=$(
    DECK_ARG_VERSION="$PINNED_RAW" node -e '
      const raw = process.env.DECK_ARG_VERSION || "";
      const v = raw.startsWith("v") ? raw.slice(1) : raw;
      if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(v)) {
        console.error("无效的 MATT_DECK_VERSION（需要 v<semver> 或 <semver>）：" + raw);
        process.exit(1);
      }
      console.log(v);
    '
  )
fi

if [ "$IS_LOOPBACK_HTTP" = "1" ]; then
  CURL_PROTO="=http,https"
else
  CURL_PROTO="=https"
fi

# 3. Validate $HOME and $HOME/.matt-deck shape & writability.
if [ -z "${HOME:-}" ] || [ ! -d "$HOME" ]; then
  printf 'HOME 目录无效：%s\n' "${HOME:-}" >&2
  exit 1
fi

DECK_HOME="$HOME/.matt-deck"
MANAGED_DIR="$DECK_HOME/plugin"
PREV_DIR="$DECK_HOME/.plugin.prev"
LOCK_DIR="$DECK_HOME/.plugin.lock"

if [ -L "$DECK_HOME" ]; then
  printf '%s 是符号链接，不是真实目录，已拒绝安装。\n' "$DECK_HOME" >&2
  exit 1
elif [ -e "$DECK_HOME" ]; then
  if [ ! -d "$DECK_HOME" ]; then
    printf '%s 不是目录，已拒绝安装。\n' "$DECK_HOME" >&2
    exit 1
  fi
  if [ ! -w "$DECK_HOME" ]; then
    printf '%s 不可写，已拒绝安装。\n' "$DECK_HOME" >&2
    exit 1
  fi
else
  if [ ! -w "$HOME" ]; then
    printf '%s 不可写，无法创建 %s。\n' "$HOME" "$DECK_HOME" >&2
    exit 1
  fi
  mkdir "$DECK_HOME"
fi

# 4. Acquire POSIX atomic mkdir lock (never auto-reclaim by PID or timeout).
LOCK_HELD=0
STAGING_DIR=""
PRESERVE_DISK=0

cleanup() {
  if [ "$PRESERVE_DISK" = "0" ] && [ -n "$STAGING_DIR" ] && [ -e "$STAGING_DIR" ]; then
    rm -rf "$STAGING_DIR" 2>/dev/null || true
    STAGING_DIR=""
  fi
  if [ "$LOCK_HELD" = "1" ]; then
    rmdir "$LOCK_DIR" 2>/dev/null || true
    LOCK_HELD=0
  fi
}

trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  if [ -e "$LOCK_DIR" ] || [ -L "$LOCK_DIR" ]; then
    printf '检测到互斥锁已存在：%s\n请先确认没有其他 Matt Deck 安装或更新进程正在运行，再手动删除该锁目录后重试。\n' "$LOCK_DIR" >&2
  else
    printf '无法创建互斥锁目录：%s\n' "$LOCK_DIR" >&2
  fi
  exit 1
fi
LOCK_HELD=1

# Helper: verify a directory has valid managed ownership (and optionally required entrypoints).
verify_managed_dir() {
  DECK_ARG_DIR="$1" DECK_ARG_ENTRYPOINTS="$2" node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const dir = process.env.DECK_ARG_DIR;
    const checkEntrypoints = process.env.DECK_ARG_ENTRYPOINTS === "1";
    const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
    const REQUIRED = [
      "package.json",
      ".claude-plugin/plugin.json",
      "server/main.ts",
      "cli/codex.ts",
      "cli/main.ts",
      "cli/end-session.ts",
      "codex/pane.html",
      "skills/configure/SKILL.md",
    ];
    const fail = msg => { console.error(msg); process.exit(1); };
    let st;
    try { st = fs.lstatSync(dir); } catch { fail("目录不存在：" + dir); }
    if (st.isSymbolicLink() || !st.isDirectory()) fail("不是真实目录：" + dir);

    const markerPath = path.join(dir, ".matt-deck-managed");
    let mst;
    try { mst = fs.lstatSync(markerPath); } catch { fail("缺少托管归属标记：" + markerPath); }
    if (mst.isSymbolicLink() || !mst.isFile()) fail("托管归属标记不是普通文件：" + markerPath);
    let marker;
    try { marker = JSON.parse(fs.readFileSync(markerPath, "utf8")); } catch { fail("托管归属标记 JSON 无效：" + markerPath); }
    if (!marker || typeof marker !== "object" || marker.managed !== true || typeof marker.version !== "string" || !SEMVER.test(marker.version)) {
      fail("托管归属标记内容无效：" + markerPath);
    }

    const manifestPath = path.join(dir, ".claude-plugin", "plugin.json");
    let pst;
    try { pst = fs.lstatSync(manifestPath); } catch { fail("缺少插件清单：" + manifestPath); }
    if (pst.isSymbolicLink() || !pst.isFile()) fail("插件清单不是普通文件：" + manifestPath);
    let manifest;
    try { manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")); } catch { fail("插件清单 JSON 无效：" + manifestPath); }
    if (!manifest || typeof manifest !== "object" || manifest.name !== "matt-deck" || typeof manifest.version !== "string" || !SEMVER.test(manifest.version)) {
      fail("插件清单不是有效的 matt-deck：" + manifestPath);
    }
    if (manifest.version !== marker.version) {
      fail("托管归属标记版本（" + marker.version + "）与 plugin.json（" + manifest.version + "）不一致：" + dir);
    }

    if (checkEntrypoints) {
      for (const rel of REQUIRED) {
        const p = path.join(dir, rel);
        let est;
        try { est = fs.lstatSync(p); } catch { fail("缺少必需入口文件：" + p); }
        if (est.isSymbolicLink() || !est.isFile()) fail("必需入口不是普通文件：" + p);
        try { fs.accessSync(p, fs.constants.R_OK); } catch { fail("必需入口不可读：" + p); }
      }
    }
  '
}

# Helper: verify a directory and every subdirectory inside it are readable,
# traversable, and writable so recursive removal during recovery/swap cannot fail mid-way.
check_dir_tree_writable() {
  DECK_ARG_DIR="$1" node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const root = process.env.DECK_ARG_DIR;
    const fail = msg => { console.error(msg); process.exit(1); };
    const st = fs.lstatSync(root);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      fail(root + " 是符号链接或非目录，已拒绝安装且未改动任何文件。");
    }
    const walk = dir => {
      try {
        fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
      } catch {
        fail(dir + " 不可写，已拒绝安装且未改动任何文件。");
      }
      let names;
      try {
        names = fs.readdirSync(dir).sort();
      } catch {
        fail(dir + " 不可读，已拒绝安装且未改动任何文件。");
      }
      for (const name of names) {
        const child = path.join(dir, name);
        let childStat;
        try { childStat = fs.lstatSync(child); } catch { fail("无法检查目录项：" + child); }
        if (!childStat.isSymbolicLink() && childStat.isDirectory()) {
          walk(child);
        }
      }
    };
    walk(root);
  '
}

# 5. Under lock: ADR-0008 shape, writability, crash recovery & ownership checks before network calls.
if [ -L "$MANAGED_DIR" ] || { [ -e "$MANAGED_DIR" ] && [ ! -d "$MANAGED_DIR" ]; }; then
  printf '%s 是符号链接或非目录，已拒绝安装且未改动任何文件。\n' "$MANAGED_DIR" >&2
  exit 1
fi
if [ -L "$PREV_DIR" ] || { [ -e "$PREV_DIR" ] && [ ! -d "$PREV_DIR" ]; }; then
  printf '%s 是符号链接或非目录，已拒绝安装且未改动任何文件。\n' "$PREV_DIR" >&2
  exit 1
fi
if [ -d "$MANAGED_DIR" ]; then
  check_dir_tree_writable "$MANAGED_DIR"
fi
if [ -d "$PREV_DIR" ]; then
  check_dir_tree_writable "$PREV_DIR"
fi

HAD_PLUGIN=0
if [ ! -e "$MANAGED_DIR" ] && [ -d "$PREV_DIR" ]; then
  verify_managed_dir "$PREV_DIR" 1
  mv "$PREV_DIR" "$MANAGED_DIR"
  printf '检测到切换中断残留，已先将 %s 恢复为 %s。\n' "$PREV_DIR" "$MANAGED_DIR"
  HAD_PLUGIN=1
elif [ -d "$MANAGED_DIR" ] && [ -d "$PREV_DIR" ]; then
  verify_managed_dir "$MANAGED_DIR" 1
  verify_managed_dir "$PREV_DIR" 0
  rm -rf "$PREV_DIR"
  HAD_PLUGIN=1
elif [ -d "$MANAGED_DIR" ]; then
  verify_managed_dir "$MANAGED_DIR" 0
  HAD_PLUGIN=1
fi

# 6. Create private staging directory on the same filesystem (~/.matt-deck/).
STAGING_CANDIDATE="$DECK_HOME/.plugin.staging.$$"
if [ -e "$STAGING_CANDIDATE" ] || [ -L "$STAGING_CANDIDATE" ]; then
  STAGING_N=1
  while [ -e "${STAGING_CANDIDATE}.${STAGING_N}" ] || [ -L "${STAGING_CANDIDATE}.${STAGING_N}" ]; do
    STAGING_N=$((STAGING_N + 1))
  done
  STAGING_CANDIDATE="${STAGING_CANDIDATE}.${STAGING_N}"
fi
mkdir -m 0700 "$STAGING_CANDIDATE"
STAGING_DIR="$STAGING_CANDIDATE"
DL_DIR="$STAGING_DIR/download"
EXTRACT_DIR="$STAGING_DIR/extract"
mkdir -m 0700 "$DL_DIR"
mkdir -m 0700 "$EXTRACT_DIR"

# 7. Resolve target version via HTTP 302 redirect on /releases/latest (never GitHub REST API).
if [ -z "$TARGET_VERSION" ]; then
  HEADERS_FILE="$STAGING_DIR/latest.headers"
  LATEST_URL="${BASE_URL}/releases/latest"
  if ! curl -gsS --max-time 30 --proto "$CURL_PROTO" -D "$HEADERS_FILE" -o /dev/null "$LATEST_URL"; then
    printf '请求最新版本失败：%s\n' "$LATEST_URL" >&2
    exit 1
  fi
  TARGET_VERSION=$(
    DECK_ARG_HEADERS="$HEADERS_FILE" DECK_ARG_LATEST_URL="$LATEST_URL" node -e '
      const fs = require("node:fs");
      const raw = fs.readFileSync(process.env.DECK_ARG_HEADERS, "utf8");
      const blocks = raw.split(/\r?\n\r?\n/).map(b => b.trim()).filter(Boolean);
      if (blocks.length === 0) {
        console.error("解析最新版本失败：未收到 HTTP 响应头");
        process.exit(1);
      }
      const lines = blocks[blocks.length - 1].split(/\r?\n/);
      const statusMatch = /^HTTP\/\S+\s+(\d{3})\b/.exec(lines[0] || "");
      const code = statusMatch ? Number(statusMatch[1]) : 0;
      if (![301, 302, 303, 307, 308].includes(code)) {
        console.error("解析最新版本失败：期望 3xx 重定向，实际 HTTP " + code);
        process.exit(1);
      }
      const locLine = lines.slice(1).find(l => /^location\s*:/i.test(l));
      if (!locLine) {
        console.error("解析最新版本失败：响应缺少 Location 头");
        process.exit(1);
      }
      const loc = locLine.replace(/^location\s*:\s*/i, "").trim();
      let resolved;
      try {
        resolved = new URL(loc, process.env.DECK_ARG_LATEST_URL);
      } catch {
        console.error("解析最新版本失败：Location 无效：" + loc);
        process.exit(1);
      }
      const m = /\/releases\/tag\/v([^/]+)$/.exec(resolved.pathname);
      const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
      if (!m || !SEMVER.test(m[1])) {
        console.error("解析最新版本失败：重定向目标不是 /releases/tag/v<semver>：" + loc);
        process.exit(1);
      }
      console.log(m[1]);
    '
  )
fi

# 8. Download archive and SHA256SUMS from fixed tag URL and verify SHA-256 BEFORE extraction.
ARCHIVE_NAME="matt-deck-plugin-v${TARGET_VERSION}.tar.gz"
DOWNLOAD_BASE="${BASE_URL}/releases/download/v${TARGET_VERSION}"
ARCHIVE_PATH="$DL_DIR/$ARCHIVE_NAME"
SUMS_PATH="$DL_DIR/SHA256SUMS"

if ! curl -gfsSL --max-time 60 --max-redirs 5 --proto "$CURL_PROTO" --proto-redir "$CURL_PROTO" -o "$ARCHIVE_PATH" "${DOWNLOAD_BASE}/${ARCHIVE_NAME}"; then
  printf '下载发布归档失败：%s/%s\n' "$DOWNLOAD_BASE" "$ARCHIVE_NAME" >&2
  exit 1
fi
if ! curl -gfsSL --max-time 30 --max-redirs 5 --proto "$CURL_PROTO" --proto-redir "$CURL_PROTO" -o "$SUMS_PATH" "${DOWNLOAD_BASE}/SHA256SUMS"; then
  printf '下载 SHA256SUMS 失败：%s/SHA256SUMS\n' "$DOWNLOAD_BASE" >&2
  exit 1
fi

EXPECTED_SHA=$(
  DECK_ARG_SUMS="$SUMS_PATH" DECK_ARG_ARCHIVE="$ARCHIVE_NAME" node -e '
    const fs = require("node:fs");
    const { isUtf8 } = require("node:buffer");
    const bytes = fs.readFileSync(process.env.DECK_ARG_SUMS);
    if (!isUtf8(bytes)) {
      console.error("SHA256SUMS 不是有效的 UTF-8");
      process.exit(1);
    }
    const content = bytes.toString("utf8");
    const trimmed = content.endsWith("\n") ? content.slice(0, -1) : content;
    if (trimmed.length === 0 || trimmed.includes("\n") || trimmed.includes("\r")) {
      console.error("SHA256SUMS 必须仅包含一行校验记录");
      process.exit(1);
    }
    const match = /^([0-9a-f]{64})  ([^\s/]+)$/.exec(trimmed);
    if (!match) {
      console.error("SHA256SUMS 格式无效：" + trimmed);
      process.exit(1);
    }
    if (match[2] !== process.env.DECK_ARG_ARCHIVE) {
      console.error("SHA256SUMS 文件名不匹配：期望 " + process.env.DECK_ARG_ARCHIVE + "，实际 " + match[2]);
      process.exit(1);
    }
    console.log(match[1]);
  '
)

if [ "$SHA256_CMD" = "shasum" ]; then
  SHA_LINE=$(shasum -a 256 "$ARCHIVE_PATH")
else
  SHA_LINE=$(sha256sum "$ARCHIVE_PATH")
fi
ACTUAL_SHA=$(printf '%s\n' "$SHA_LINE" | awk '{print $1}')

if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  printf 'SHA-256 校验失败（%s）：\n  期望：%s\n  实际：%s\n' "$ARCHIVE_NAME" "$EXPECTED_SHA" "$ACTUAL_SHA" >&2
  exit 1
fi

# 9. Audit tar entries (`tar -tzf` and `tar -tvzf`) BEFORE extraction.
TAR_LIST_FILE="$STAGING_DIR/tar.list"
TAR_VERBOSE_FILE="$STAGING_DIR/tar.verbose"
if ! COPYFILE_DISABLE=1 tar -tzf "$ARCHIVE_PATH" > "$TAR_LIST_FILE"; then
  printf '读取归档条目失败：%s\n' "$ARCHIVE_NAME" >&2
  exit 1
fi
if ! COPYFILE_DISABLE=1 tar -tvzf "$ARCHIVE_PATH" > "$TAR_VERBOSE_FILE"; then
  printf '读取归档详细条目失败：%s\n' "$ARCHIVE_NAME" >&2
  exit 1
fi

DECK_ARG_LIST="$TAR_LIST_FILE" DECK_ARG_VERBOSE="$TAR_VERBOSE_FILE" node -e '
  const fs = require("node:fs");
  const ROOT = "matt-deck-plugin";
  const REQUIRED = [
    "package.json",
    ".claude-plugin/plugin.json",
    "server/main.ts",
    "cli/codex.ts",
    "cli/main.ts",
    "cli/end-session.ts",
    "codex/pane.html",
    "skills/configure/SKILL.md",
  ];
  const splitLines = text => text.split("\n").map(l => l.endsWith("\r") ? l.slice(0, -1) : l).filter(Boolean);
  const fail = msg => { console.error(msg); process.exit(1); };
  const isForbiddenSeg = s => s === "node_modules" || s === ".git" || s === ".DS_Store" || s.startsWith("._") || s === "tests" || s === "__tests__";
  const isTestFile = n => /\.(?:test|spec)\.[^./]+$/i.test(n);

  const verboseLines = splitLines(fs.readFileSync(process.env.DECK_ARG_VERBOSE, "utf8"));
  if (verboseLines.length === 0) fail("归档内容为空");
  for (const line of verboseLines) {
    const ch = line[0];
    if (ch !== "-" && ch !== "d") fail("归档包含非法非普通文件条目：" + line);
  }

  const entries = splitLines(fs.readFileSync(process.env.DECK_ARG_LIST, "utf8"));
  if (entries.length === 0) fail("归档条目列表为空");
  const seen = new Set();
  for (const entry of entries) {
    if (!entry || entry.includes("\0") || entry.includes("\\")) fail("非法归档路径：" + entry);
    if (entry.startsWith("/")) fail("归档包含绝对路径：" + entry);
    if (entry === "." || entry === "./" || entry.startsWith("./")) fail("归档包含非法相对路径前缀：" + entry);
    const isDir = entry.endsWith("/");
    const norm = isDir ? entry.slice(0, -1) : entry;
    if (!norm || norm.endsWith("/")) fail("归档包含空路径段：" + entry);
    const segs = norm.split("/");
    if (segs.some(s => !s)) fail("归档包含空路径段：" + entry);
    if (segs.some(s => s === "." || s === "..")) fail("归档包含路径穿越：" + entry);
    if (segs[0] !== ROOT) fail("归档条目不在 " + ROOT + "/ 下：" + entry);
    const inner = segs.slice(1);
    for (const seg of inner) {
      if (isForbiddenSeg(seg)) fail("归档包含禁止路径段：" + entry);
    }
    if (isDir || inner.length === 0) continue;
    if (isTestFile(inner[inner.length - 1])) fail("归档包含禁止测试文件：" + entry);
    const rel = inner.join("/");
    if (seen.has(rel)) fail("归档包含重复条目：" + entry);
    seen.add(rel);
  }
  const missing = REQUIRED.filter(r => !seen.has(r));
  if (missing.length > 0) fail("归档缺少必需入口文件：" + missing.join(", "));
'

# 10. Extract to private staging, audit tree, verify 3-way version, and write .matt-deck-managed.
COPYFILE_DISABLE=1 tar -xzf "$ARCHIVE_PATH" -C "$EXTRACT_DIR"

DECK_ARG_EXTRACT="$EXTRACT_DIR" DECK_ARG_VER="$TARGET_VERSION" node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const ROOT = "matt-deck-plugin";
  const REQUIRED = [
    "package.json",
    ".claude-plugin/plugin.json",
    "server/main.ts",
    "cli/codex.ts",
    "cli/main.ts",
    "cli/end-session.ts",
    "codex/pane.html",
    "skills/configure/SKILL.md",
  ];
  const fail = msg => { console.error(msg); process.exit(1); };
  const isForbiddenSeg = s => s === "node_modules" || s === ".git" || s === ".DS_Store" || s.startsWith("._");
  const isTestDir = s => s === "tests" || s === "__tests__";
  const isTestFile = n => /\.(?:test|spec)\.[^./]+$/i.test(n);

  const extractDir = process.env.DECK_ARG_EXTRACT;
  const expectedVer = process.env.DECK_ARG_VER;
  const top = fs.readdirSync(extractDir);
  if (top.length !== 1 || top[0] !== ROOT) {
    fail("归档解压顶层目录必须仅为 " + ROOT + "，实际为 " + JSON.stringify(top));
  }
  const pluginDir = path.join(extractDir, ROOT);
  const rootStat = fs.lstatSync(pluginDir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) fail("解压目录不是真实目录");

  const seen = new Set();
  const walk = (dir, relDir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const rel = relDir ? relDir + "/" + name : name;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) fail("解压树包含符号链接：" + rel);
      if (!st.isFile() && !st.isDirectory()) fail("解压树包含非普通文件：" + rel);
      if (st.isFile() && st.nlink > 1) fail("解压树包含硬链接：" + rel);
      if (isForbiddenSeg(name) || (st.isDirectory() && isTestDir(name))) fail("解压树包含禁止条目：" + rel);
      if (st.isDirectory()) {
        walk(full, rel);
      } else {
        if (isTestFile(name)) fail("解压树包含测试文件：" + rel);
        seen.add(rel);
      }
    }
  };
  walk(pluginDir, "");
  const missing = REQUIRED.filter(r => !seen.has(r));
  if (missing.length > 0) fail("解压后缺少必需入口：" + missing.join(", "));

  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, ".claude-plugin", "plugin.json"), "utf8"));
  if (!manifest || manifest.name !== "matt-deck") fail("plugin.json name 不是 matt-deck");
  const serverMain = fs.readFileSync(path.join(pluginDir, "server", "main.ts"), "utf8");
  const paneHtml = fs.readFileSync(path.join(pluginDir, "codex", "pane.html"), "utf8");
  const pickOne = (text, re, label) => {
    const matches = Array.from(text.matchAll(re));
    if (matches.length !== 1 || !matches[0][2]) fail("无法提取唯一 " + label);
    return matches[0][2];
  };
  const serverVer = pickOne(serverMain, /\bserverInfo\s*:\s*\{[^{}]*?\bversion\s*:\s*(["\x27])([^"\x27]+)\1[^{}]*\}/g, "serverInfo.version");
  const paneVer = pickOne(paneHtml, /\bappInfo\s*:\s*\{[^{}]*?\bversion\s*:\s*(["\x27])([^"\x27]+)\1[^{}]*\}/g, "appInfo.version");
  if (manifest.version !== expectedVer || serverVer !== expectedVer || paneVer !== expectedVer) {
    fail("三处版本号与目标版本 v" + expectedVer + " 不一致：plugin.json=" + manifest.version + ", server/main.ts=" + serverVer + ", codex/pane.html=" + paneVer);
  }

  const markerPath = path.join(pluginDir, ".matt-deck-managed");
  fs.writeFileSync(markerPath, JSON.stringify({ managed: true, version: expectedVer }) + "\n", { mode: 0o644 });
  const checkMarker = JSON.parse(fs.readFileSync(markerPath, "utf8"));
  if (!checkMarker || checkMarker.managed !== true || checkMarker.version !== expectedVer) {
    fail("写入托管归属标记校验失败");
  }
'

# 11. Two-stage atomic swap with rollback on failure, then release lock BEFORE codex.ts install.
STAGED_PLUGIN="$EXTRACT_DIR/matt-deck-plugin"
if [ "$HAD_PLUGIN" = "0" ]; then
  mv "$STAGED_PLUGIN" "$MANAGED_DIR"
  verify_managed_dir "$MANAGED_DIR" 1
else
  mv "$MANAGED_DIR" "$PREV_DIR"
  if ! mv "$STAGED_PLUGIN" "$MANAGED_DIR"; then
    if mv "$PREV_DIR" "$MANAGED_DIR" 2>/dev/null; then
      printf '原子替换托管副本失败，已自动回滚到原版本：%s\n' "$MANAGED_DIR" >&2
    else
      PRESERVE_DISK=1
      printf '原子替换托管副本失败且回滚失败，已保留磁盘现场未删除任何目录：\n  plugin: %s\n  prev: %s\n  staging: %s\n' "$MANAGED_DIR" "$PREV_DIR" "$STAGED_PLUGIN" >&2
    fi
    exit 1
  fi
  if ! verify_managed_dir "$MANAGED_DIR" 1; then
    FAILED_SWAP="$STAGING_DIR/failed-swap"
    if mv "$MANAGED_DIR" "$FAILED_SWAP" 2>/dev/null; then
      if mv "$PREV_DIR" "$MANAGED_DIR" 2>/dev/null; then
        printf '切换后校验失败，已自动回滚到原版本：%s\n' "$MANAGED_DIR" >&2
      else
        PRESERVE_DISK=1
        printf '切换后校验失败且回滚失败，已保留磁盘现场：\n  plugin: %s\n  prev: %s\n  failed-swap: %s\n' "$MANAGED_DIR" "$PREV_DIR" "$FAILED_SWAP" >&2
      fi
    else
      PRESERVE_DISK=1
      printf '切换后校验失败且回滚失败，已保留磁盘现场：\n  plugin: %s\n  prev: %s\n' "$MANAGED_DIR" "$PREV_DIR" >&2
    fi
    exit 1
  fi
  rm -rf "$PREV_DIR"
fi

rm -rf "$STAGING_DIR"
STAGING_DIR=""
rmdir "$LOCK_DIR"
LOCK_HELD=0

printf '步骤 1/2 完成：已部署 Matt Deck 托管副本到 %s（v%s）。\n' "$MANAGED_DIR" "$TARGET_VERSION"

# 12. Step 2/2: Register Deck into Codex via the deployed managed copy.
INSTALL_EXIT=0
node "$MANAGED_DIR/cli/codex.ts" install || INSTALL_EXIT=$?
if [ "$INSTALL_EXIT" -eq 0 ]; then
  printf '步骤 2/2 完成：Codex 宿主注册与钩子接入已完成（v%s）。\n' "$TARGET_VERSION"
else
  printf '\n步骤 1/2 已成功：托管副本已部署到 %s（v%s）。\n' "$MANAGED_DIR" "$TARGET_VERSION" >&2
  printf '步骤 2/2 失败：Codex 宿主注册未完成（退出码 %s）。\n' "$INSTALL_EXIT" >&2
  printf '请根据上方错误修复后，直接重新运行：\n  node "%s/cli/codex.ts" install\n' "$MANAGED_DIR" >&2
  exit "$INSTALL_EXIT"
fi
