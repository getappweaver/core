#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 || ! $1 =~ ^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+$ || ! $3 =~ ^npub1[0-9a-z]{58}$ ]]; then
  printf 'Usage: bash %s USER@VPS SSH_KEY PHONE_NPUB\n' "$0" >&2
  exit 2
fi

desktop=$(fipsctl show status | jq -er '.npub')
[[ $desktop =~ ^npub1[0-9a-z]{58}$ && $desktop != "$3" ]]

# Both interpolated arguments are restricted to npub characters above.
remote=$(cat <<'SH'
set -eu
umask 077
doas -n docker info >/dev/null
dir="$HOME/appweaver-fips-relay"
mkdir -m 700 "$dir"
cd "$dir"
tar -xf -
mkdir -m 700 fips-transit-state
cp transit.yaml fips-transit-state/fips.yaml
printf '%s\n' "$1" "$2" > fips-transit-state/peers.allow
printf 'ALL\n' > fips-transit-state/peers.deny
doas -n docker build --platform linux/amd64 -t appweaver-fips-probe -f Dockerfile.probe .
doas -n docker run -d --name appweaver-fips-transit -p 8443:8443/tcp \
  --mount "type=bind,src=$PWD/fips-transit-state,dst=/etc/fips" \
  --entrypoint /usr/local/bin/fips appweaver-fips-probe -c /etc/fips/fips.yaml
for attempt in 1 2 3 4 5; do
  if doas -n docker exec appweaver-fips-transit fipsctl -s /tmp/fips-transit.sock acl show; then
    exec doas -n docker exec appweaver-fips-transit fipsctl -s /tmp/fips-transit.sock show status
  fi
  sleep 1
done
doas -n docker logs appweaver-fips-transit >&2
exit 1
SH
)

tar -C "$(dirname "$0")" -cf - Dockerfile.probe Dockerfile.probe.dockerignore probe.sh transit.yaml |
  /usr/bin/ssh -T -o UseKeychain=yes -o BatchMode=yes -o IdentitiesOnly=yes \
    -o StrictHostKeyChecking=yes -i "$2" "$1" \
    "set -- '$desktop' '$3'; $remote"
