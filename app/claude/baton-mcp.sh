#!/bin/sh
# Starts the Baton MCP server inside Baton.app. The Claude Desktop extension (Baton.mcpb) and the
# Cowork plugin both run this, so they always use the installed app's baton and never a copy of it.
for app in "$BATON_APP" /Applications/Baton.app "$HOME/Applications/Baton.app"; do
  if [ -n "$app" ] && [ -x "$app/Contents/Resources/node" ]; then
    exec "$app/Contents/Resources/node" "$app/Contents/Resources/baton/bin/baton.js" mcp
  fi
done
echo "baton: Baton.app is not in /Applications or ~/Applications on this $(uname -s) machine ($(hostname)). Install Baton from Baton.dmg, then reopen Claude." >&2
exit 1
