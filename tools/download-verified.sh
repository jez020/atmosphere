#!/bin/sh
# Download inert assets atomically, over HTTPS only, and check their pinned bytes.
set -eu
url=$1
expected=$2
output=$3
limit=$4
if [ -f "$output" ] && [ "$(shasum -a 256 "$output" | cut -d ' ' -f 1)" = "$expected" ]; then
  exit 0
fi
tmp=$(mktemp "${output}.download.XXXXXX")
trap 'rm -f "$tmp"' EXIT HUP INT TERM
curl -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 10 --max-time 60 \
  --max-filesize "$limit" -A atmosphere-asset-fetch/1.0 -o "$tmp" "$url"
[ "$(wc -c < "$tmp" | tr -d ' ')" -le "$limit" ] || { echo 'Asset exceeds size limit' >&2; exit 1; }
actual=$(shasum -a 256 "$tmp" | cut -d ' ' -f 1)
[ "$actual" = "$expected" ] || { echo 'Asset checksum mismatch; existing file was preserved' >&2; exit 1; }
mv -f "$tmp" "$output"
