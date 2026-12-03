#!/bin/bash
# End-to-end demo in a throwaway repository: an agent commits, then a human
# commits stale content, and both changes end up in the resulting commit.
set -euo pipefail

CLI="$(cd "$(dirname "$0")/.." && pwd)/bin/moc.js"
DIR="$(mktemp -d)"
cd "$DIR"
git init -q .
git config user.email demo@example.com
git config user.name Demo

printf "L1\nL2\nL3\n" > index.js
git add index.js && git commit -qm base

node "$CLI" init >/dev/null

printf "L1\nL2\nL3-agent\n" > /tmp/moc-demo-agent.js
node "$CLI" commit -m "agent: line 3" --set index.js=/tmp/moc-demo-agent.js >/dev/null
echo "agent committed line 3"

printf "L1-bash\nL2\nL3\n" > index.js
git add index.js && git commit -qm "human: line 1"
echo "human committed stale content (line 1)"
echo
echo "HEAD:index.js"
git show HEAD:index.js
echo
echo "working tree (untouched, as the tool promises)"
cat index.js
