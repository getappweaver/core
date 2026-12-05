#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 || ! $1 =~ ^[0-9]{1,5}$ ]] || (( 10#$1 < 1 || 10#$1 > 65535 )); then
  printf 'Usage: bash %s APPWEAVER_PORT [LAN_HOST:UDP_PORT]\n' "$0" >&2
  exit 2
fi

endpoint=${2-}
if [[ -n $endpoint ]]; then
  if [[ ! $endpoint =~ ^[A-Za-z0-9.-]{1,253}:([0-9]{1,5})$ ]] ||
    (( 10#${BASH_REMATCH[1]} < 1 || 10#${BASH_REMATCH[1]} > 65535 )); then
    printf 'Invalid LAN endpoint\n' >&2
    exit 2
  fi
fi

npub=$(fipsctl show status | jq -er '.npub')
jq -nc --arg npub "$npub" --argjson port "$((10#$1))" --arg lan "$endpoint" \
  '{type:"appweaver-peer",version:1,npub:$npub,port:$port} + (if $lan == "" then {} else {lanEndpoint:$lan} end)' |
  qrencode -t ANSIUTF8
