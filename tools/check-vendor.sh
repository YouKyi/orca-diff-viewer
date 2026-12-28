#!/bin/sh
# highlight.js is vendored, so no dependency scanner sees it. Checks that our copy
# matches the npm package and that its version has no known vulnerability.
set -eu
cd "$(dirname "$0")/.."

version=$(sed -nE '1s/.*highlight\.js ([0-9]+\.[0-9]+\.[0-9]+),.*/\1/p' editor/vendor/hljs.js)
[ -n "$version" ] || { echo "no highlight.js version in editor/vendor/hljs.js" >&2; exit 1; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
npm pack --silent --pack-destination "$tmp" "highlight.js@$version" > /dev/null
tar -xzf "$tmp/highlight.js-$version.tgz" -C "$tmp"
node tools/vendor-hljs.mjs "$tmp/package"
git diff --exit-code --stat -- editor/vendor || { echo "editor/vendor differs from highlight.js $version on npm" >&2; exit 1; }

answer=$(curl -fsS https://api.osv.dev/v1/query \
  -d "{\"version\":\"$version\",\"package\":{\"name\":\"highlight.js\",\"ecosystem\":\"npm\"}}")
found=$(printf '%s' "$answer" | jq -r '.vulns[]?.id')
[ -z "$found" ] || { echo "highlight.js $version has known vulnerabilities:" "$found" >&2; exit 1; }
echo "highlight.js $version: matches npm, no known vulnerability"
