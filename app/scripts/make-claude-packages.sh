#!/usr/bin/env bash
# Build the two ways Claude's apps load Baton, next to the DMG:
#   build/Baton.mcpb    Claude Desktop extension (chat), installed from Settings → Extensions
#   build/Baton.plugin  Cowork plugin, uploaded in Cowork → Customize
# Both hold only claude/baton-mcp.sh, which starts `baton mcp` inside the installed Baton.app, so
# there is one server and it updates with the app. The plugin also carries the guide as a skill,
# made from skill/SKILL.md the same way the server's help tool makes it.
set -euo pipefail

cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
VERSION="$(node -p "require('$REPO_ROOT/package.json').version")"
STAGE="build/claude-staging"

rm -rf "$STAGE" build/Baton.mcpb build/Baton.plugin
mkdir -p "$STAGE/mcpb/server" "$STAGE/plugin/.claude-plugin" "$STAGE/plugin/server" "$STAGE/plugin/skills/baton"

echo "▸ Claude Desktop extension…"
install -m 755 claude/baton-mcp.sh "$STAGE/mcpb/server/baton-mcp.sh"
sed "s/__VERSION__/$VERSION/" claude/mcpb-manifest.json > "$STAGE/mcpb/manifest.json"
cp src-tauri/icons/icon.png "$STAGE/mcpb/icon.png"
(cd "$STAGE/mcpb" && zip -qrX ../../Baton.mcpb .)

echo "▸ Cowork plugin…"
install -m 755 claude/baton-mcp.sh "$STAGE/plugin/server/baton-mcp.sh"
sed "s/__VERSION__/$VERSION/" claude/plugin.json > "$STAGE/plugin/.claude-plugin/plugin.json"
cp claude/plugin-mcp.json "$STAGE/plugin/.mcp.json"
node --input-type=module -e "
import { mcpGuide } from '$REPO_ROOT/src/guide.js';
const description = 'Use when you need a browser to open and operate websites, fill forms, read pages, download files, or use sites the user is signed in to. Drives the user\\'s own local Google Chrome through the baton MCP tools run, wait and help.';
process.stdout.write('---\nname: baton\ndescription: ' + JSON.stringify(description) + '\n---\n\n' + mcpGuide().text + '\n');
" > "$STAGE/plugin/skills/baton/SKILL.md"
(cd "$STAGE/plugin" && zip -qrX ../../Baton.plugin .)

rm -rf "$STAGE"
echo "✓ Built build/Baton.mcpb ($(du -h build/Baton.mcpb | cut -f1)) and build/Baton.plugin ($(du -h build/Baton.plugin | cut -f1))"
