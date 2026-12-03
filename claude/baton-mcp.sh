#!/bin/sh
dir="$HOME/.local/share/baton/current"
if [ -x "$dir/node" ]; then
  exec "$dir/node" "$dir/bin/baton.js" mcp
fi
echo "baton: the baton command is not installed on this $(uname -s) machine ($(hostname)). In Terminal, run: curl -fsSL https://raw.githubusercontent.com/GA-MO/baton/main/install.sh | bash, then reopen Claude." >&2
exit 1
