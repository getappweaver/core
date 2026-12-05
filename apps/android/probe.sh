#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 || ! $1 =~ ^npub1[0-9a-z]+$ || ! $2 =~ ^[0-9A-Za-z.-]+:[0-9]+$ || ! $3 =~ ^[0-9]+$ ]]; then
  printf 'Usage: %s DESKTOP_NPUB UDP_HOST:PORT APPWEAVER_PORT\n' "$0" >&2
  exit 2
fi

work=$(mktemp -d)
socket="$work/control.sock"
cat > "$work/fips.yaml" <<EOF
node:
  leaf_only: true
  control:
    socket_path: "$socket"
tun:
  enabled: true
  name: fips0
  mtu: 1280
dns:
  enabled: true
  bind_addr: "::1"
  port: 5354
transports:
  udp:
    bind_addr: "0.0.0.0:0"
peers:
  - npub: "$1"
    addresses:
      - transport: udp
        addr: "$2"
    connect_policy: auto_connect
EOF

fips --version
fips -c "$work/fips.yaml" &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" || true' EXIT
for attempt in {1..50}; do
  [[ -S $socket ]] && break
  kill -0 "$pid" || exit 1
  sleep 0.2
done
[[ -S $socket ]] || { printf 'FIPS control socket was not ready\n' >&2; exit 1; }
address=$(dig +time=2 +tries=2 +short -p 5354 @::1 "$1.fips" AAAA)
[[ $address == fd*:* ]] || { printf 'No FIPS IPv6 address for %s\n' "$1" >&2; exit 1; }
ip -6 route get "$address"
code=$(curl --noproxy '*' --connect-timeout 10 --max-time 15 -sS -D "$work/headers" \
  -o "$work/body" -w '%{http_code}' "http://[$address]:$3/api/health") || code=000
cat "$work/headers"
if [[ -f $work/body ]]; then
  cat "$work/body"
  printf '\n'
fi
fipsctl -s "$socket" show peers
fipsctl -s "$socket" show transports
[[ $code == 200 ]]
