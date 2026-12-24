# Android Companion development

For installation and pairing, start with the [Android Companion user guide](README.md).
See the [implementation plan](IMPLEMENTATION_PLAN.md) for development milestones.

## Build environment

The [Dockerfile](Dockerfile) provides JDK 17, Android SDK 35 and build tools,
NDK r28c, and the Rust toolchain used by FIPS v0.5.3 with `cargo-ndk`. The
container runs on Linux x86-64 and cross-compiles for Android ARM64. Use
`--platform linux/amd64` on both Intel and Apple Silicon hosts; Apple Silicon
requires x86-64 emulation in the container runtime.

From the repository root, build the image without sending the workspace as
build context, then open a shell with the checkout mounted:

```sh
docker build --platform linux/amd64 -t appweaver-android-builder - < apps/android/Dockerfile
docker run --rm -it --platform linux/amd64 \
  --user "$(id -u):$(id -g)" -e HOME=/workspace/apps/android/.build-cache \
  -e JAVA_TOOL_OPTIONS=-Duser.home=/workspace/apps/android/.build-cache \
  -e GRADLE_USER_HOME=/workspace/apps/android/.build-cache/gradle \
  -e ANDROID_USER_HOME=/workspace/apps/android/.build-cache/android-user \
  -v "$PWD:/workspace" appweaver-android-builder
```

Build from that shell:

```sh
(cd native && cargo ndk -t arm64-v8a -P 26 -o ../app/src/main/jniLibs build --release --locked)
./gradlew :app:assembleDebug
```

The debug APK will be under `apps/android/app/build/outputs/apk/debug/` on
the host. Install it on the phone from the host, which owns the device
connection. The image does not include release signing keys.

### Bundle the AppWeaver client

From the repository root, with the web dependencies installed, build the same
client that AppWeaver serves to browsers:

```sh
APPWEAVER_ANDROID_COMPANION=1 bunx --no-install vite build --config web/vite.config.ts \
  --outDir "$PWD/apps/android/.build-cache/companion-assets/companion" --emptyOutDir
```

Then build from the Android builder shell with
`./gradlew -PappweaverCompanion=true :app:assembleDebug`. Leave off the
property for the transport-only APK. The companion opens the bundled AppWeaver
timeline directly from an isolated WebView HTTPS origin, even while disconnected.

### Widget dock and Android Back

The Companion uses the [shared web dock](../../docs/WEB_RENDERER.md#workspace-dock-and-layout).
The WebView subscribes to Back through the existing Companion message port once
its UI is ready. The Kotlin shell forwards Back only while subscribed, and
unregisters on reload or teardown. Companion 0.1.22 adds this native capability;
older APKs can use the toolbar to open the dock after a compatible UI update.

### Update the companion UI over FIPS

The desktop's `bun run web:build` also prepares an Android-targeted UI bundle.
**Android App → Companion UI** shows the running host version, the checkout,
and the bundle being served. **Build UI** runs the standalone bundle build in
the background. **Restart AppWeaver** is available under `bun run watch` and
requires confirmation; otherwise restart from the host. The command-line build
is `bun run web:companion:build`. The desktop only offers a bundle built for its
running version, and only to authenticated phones on the companion listener.

The phone's **FIPS connection → Check host UI** uses a device proof bound to
the HTTP method and fixed maintenance route. The host loads a rebuilt bundle
for its running version on a status check or successful build, retaining the
last loaded bundle if the artifact cannot be read. Companion 0.1.23 and newer
also refresh the phone's update offer after either action. **Restart host** is
still needed to switch to a newer host version; it requires confirmation and
a host running under `bun run watch`.

After **Connect**, the Android wrapper checks the paired desktop for a compatible
bundle. When the **FIPS connection** card offers **Update UI**, tap it to fetch
the desktop's UI. The current UI remains usable while the wrapper downloads and
verifies the bundle. It reloads the UI only after verification and keeps the
previous UI if the new one fails to start. After a failed check or download, use
**Check for UI update** to retry. The APK still includes a UI for first launch
and recovery; native wrapper updates are installed as signed APK updates.
Companion Vite builds stamp the core version into the APK assets. APK 0.1.17
prefers those assets over an older or unversioned cached UI, and declines
downgrades from the host. With a matching built-in version, **Use host UI** is
an optional override for a same-version rebuild.

For a download failure, copy **FIPS connection → Connection history**. The
failed attempt records the UI version, failure stage and safe reason, bytes
received versus expected, and elapsed time. APK 0.1.18 reports known HTTP
protocol failures as safe reasons (for example, an early end of the response).
When the host provides a transfer ID, match it with the `[companion] UI response
prepared` entry under `DEBUG=1`; otherwise use the timestamp. The history does
not include request URLs, pairing data, or raw exception messages, and does not
change the displayed connection state.

For a widget that stalls or disconnects, start AppWeaver with `DEBUG=1` and
compare `[companion]` lines in the host log with the phone's connection history.
The host records socket open/close events, command execution time, and command
result size and send status without recording command payloads or results. An
accepted or queued send does not confirm that Android received the result.
Authenticated UI requests also log when the host prepares the response, which
does not confirm download completion.

### Widget fragment bridge

APK 0.1.16 (`versionCode=17`) adds a native bridge for
[widget fragments](../../docs/WEB_RENDERER.md#widget-fragment-transport).
It signs a GET for exactly `/api/web-fragments/v1/<id>` on the existing paired
HTTPS listener (normally port 6663). The WebView passes an opaque ID, never a
URL or a signing key. Native code caps each page at 256 KiB and runs up to two
fragment reads on workers separate from WebSocket setup. Cancelling a read
cancels its active HTTP call, including the signing challenge if underway.
The Companion UI queues excess reads before sending them to the bridge. Closing
a view drops its queued reads and cancels its active reads. The UI keeps a slot
occupied until the bridge replies or the request times out.

The UI detects support from the native bridge. A UI bundle update alone cannot
add the bridge to an older APK, but an APK that already has it can pick up the
queue through a [Companion UI update](README.md#update-or-unlink-the-app).

### File transfer bridge

The native transfer bridge (`transfer_bridge = "1"`) adds paired file downloads
and uploads over the existing HTTPS listener (`GET /api/web-transfers/v1/download/<id>`
and `POST /api/web-transfers/v1/upload/<id>`). The WebView passes only opaque
transfer IDs and picker metadata; native code signs the transfer requests,
prompts for a save destination via `ACTION_CREATE_DOCUMENT` and streams
downloads directly into the chosen document URI, streams `ACTION_OPEN_DOCUMENT`
picks as `multipart/form-data`, and accepts rich `image/*` pastes from Gboard
and Android's clipboard (`InputConnectionCompat` + `OnReceiveContentListener`)
without routing binary payloads through the WebView. Older APKs without
`transfer_bridge` report that a newer APK is required.

### Timeline speech with Piper

With [Piper set up on the host](../../README.md#piper-tts), Companion 0.1.27
and newer can read timeline cards aloud. The UI warms up Piper once the native
bridge and paired command connection are ready, without a browser Nostr sign-in.
It then sends one sentence at a time through the
`piper_bridge` to the authenticated `POST /api/companion/piper/v1` route and
prepares the next sentence while the current one plays. The APK holds WAVs in
memory and serves them through the same local `/media/` route as buffered files;
the WebView does not get general network access. A matching host update is
required. If warmup fails, retry using **Piper TTS** in the app menu.

### Sign a release APK locally

After [bundling the client](#bundle-the-appweaver-client), build the unsigned
release in the Android builder shell with
`./gradlew -PappweaverCompanion=true :app:assembleRelease`. Then run the following
from the repository root on the host. Set `RELEASE_KEYSTORE` to the absolute
path of your local keystore and `KEY_ALIAS` to its signing alias. To update an
existing Companion install and keep its pairing, use the same signing key as
the installed APK.

```sh
APK_DIR="$PWD/apps/android/app/build/outputs/apk/release"
RELEASE_KEYSTORE="$HOME/appweaver-android-release.p12"
KEY_ALIAS="appweaver-release"

docker run --rm -it --platform linux/amd64 \
  --user "$(id -u):$(id -g)" \
  --mount "type=bind,source=$APK_DIR,target=/apk" \
  --mount "type=bind,source=$RELEASE_KEYSTORE,target=/release.keystore,readonly" \
  appweaver-android-builder \
  bash -ec '
    tools="$ANDROID_HOME/build-tools/35.0.0"
    "$tools/zipalign" -P 16 -f 4 \
      /apk/app-release-unsigned.apk /apk/app-release-aligned.apk
    "$tools/apksigner" sign \
      --ks /release.keystore \
      --ks-key-alias "$1" \
      --out /apk/appweaver-android-arm64.apk /apk/app-release-aligned.apk
    "$tools/apksigner" verify --verbose --print-certs /apk/appweaver-android-arm64.apk
  ' bash "$KEY_ALIAS" && \
cp "$APK_DIR/appweaver-android-arm64.apk" \
   "$PWD/apps/android/appweaver-android-arm64.apk"
```

Enter the keystore password when prompted. The final `cp` runs only after
verification succeeds and puts the signed APK directly in `apps/android/` for
easy transfer to your phone. Keep the keystore and local APK out of Git.

### Publish a GitHub release APK

The **Android release APK** workflow (`.github/workflows/android-release.yml`)
builds the source at the published `vMAJOR.MINOR.PATCH` tag and attaches
`appweaver-android-arm64.apk`, its `.sha256` file, and
`appweaver-android-arm64.json` (package and version read from the signed APK)
to that GitHub release.
After publishing a release, run **Android release APK** manually from `main`
and enter the tag of the published release that contains the Android build
sources. Neither pushing nor publishing a release starts the workflow.
To retry after a workflow fix, start a fresh manual run from the updated
default branch and enter the same release tag. GitHub's **Re-run jobs** uses
the original workflow revision.
Use a new release for a new build; the workflow does not overwrite assets.
Each run builds the requested tag and reads and writes the caches on `main`:
Docker toolchain layers, Cargo downloads and compilation, and Gradle downloads.
A cold run still builds successfully and populates the caches for later runs.

Before publishing the first release, create a GitHub Actions environment named
`android-release` and set these environment secrets:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Base64 of the release keystore file, on one line |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_ALIAS` | Alias of the release signing key |
| `ANDROID_KEY_PASSWORD` | Signing key password (may match the keystore password) |

Keep a secure backup of the keystore and reuse it for every release so Android
can install updates in place. Increase `versionCode` in
`app/build.gradle.kts` for every APK release. The signed
release uses application ID `org.appweaver.android` and can coexist with the
debug probe; the first release install needs its own VPN consent and pairing.
Upgrade the release APK in place with the same signing key to retain pairing.

**Account menu → Android App** shows a download QR and link for the newest
stable GitHub release at or below the running desktop version that has the
ARM64 APK. An older APK may not be compatible. If a newer matching desktop/APK
pair is available, the dialog links to that release as a desktop update option.
When it cannot recommend a version, it links to the general release list.

The phone's **FIPS connection** panel checks the public GitHub releases via the
native app, independently of the paired host. It considers stable releases with
all three APK assets and compares the published APK's `versionCode` with the
installed package. From APK 0.1.20, **Download & install** fetches the bounded
APK into private cache, checks its published SHA-256, package name, version, and
exact signing certificate set, and shares only the verified archive with
Android's installer using a read-only content URI. Android still requires the
user to confirm the update. If installation permission is missing, the panel
opens Android settings and lets the user retry. **Update UI** still uses the
paired host's bundle.

### Pair and connect the companion

From APK 0.1.21, the unpaired FIPS panel can open the fixed host install guide
URL in Android’s browser. The APK reports whether the hint should be shown, so
older APKs do not get a button they cannot handle. The dismissal is stored in
native preferences and survives web UI updates; a saved pairing also hides it.

From **Account menu → Android App**, follow the three steps: set up FIPS on the
host, install the Android companion, and scan a pairing QR. **Set up FIPS**
opens the optional section just before Piper in AppWeaver Setup. It shows the
service, mesh identity, LAN endpoint, and standard config path when available.
**Ready** means the local FIPS checks passed. Confirm cellular access separately
with Wi-Fi off. The section links to upstream releases and includes a copyable
prompt with host diagnostics and steps for backing up, reviewing, and editing
`fips.yaml`. Check for an inline `nsec` before sharing excerpts; redact it in
the copy and keep the original value local. Never share `fips.key`. Run
administrator steps on the host, outside the browser.

On startup AppWeaver queries the running desktop FIPS daemon through `fipsctl`,
detects its mesh IPv6, npub and LAN UDP endpoint when available, and provisions
a persistent TLS identity using OpenSSL. It binds the companion listener only
to that mesh IPv6. It tries the last successful port first, then ports
6663–6672 if needed, and advertises the bound port in the pairing QR. If the
port changes, scan a fresh QR on each linked phone. If all ports are occupied,
AppWeaver logs the conflict and its regular web service stays available.

Use **Setup → FIPS for Android Companion → Enable Android Companion** to turn
the listener on or off, then manually restart AppWeaver. This works even if
the companion listener is off. The old `BOT_COMPANION_*` environment variables
are no longer read. If you used them to disable Companion or transit, save those
preferences in Setup or the Android App dialog, respectively. Keep
`.appweaver/companion-tls/` private and backed up; if the certificate changes,
scan a fresh pairing QR.

As the owner, open **Account menu → Android App → Generate pairing QR** from
localhost or an HTTPS deployment. The Android App menu also appears on plain
HTTP LAN pages, but QR actions require HTTPS or localhost to protect the pairing
secret. On the phone, tap **Scan (New)** in the timeline’s **FIPS connection**
widget, scan the QR, and approve the Android VPN prompt if asked. On later
launches tap **Connect** to reuse the saved pairing. The desktop dialog lists
up to 16 linked phones, including the reported Android model, link time and
most recent authenticated command connection. Use **Refresh list** after
pairing, then select phones and use **Remove linked phone(s)** to revoke access
and close their command connections. They must pair again to reconnect. Phones
linked before model and timestamp tracking stay authorized; their missing
details are shown as unknown or not recorded.

**Always prioritize UDP.** **Connect** tries LAN UDP on the same subnet, then
direct UDP via Nostr/STUN, then the selected transit node over UDP and finally
TCP. With no custom node configured, transit defaults to
`test-us01.fips.network` (UDP 2121, TCP 443). TCP on this public node is
best-effort and has not been verified in our setup.

In the desktop **Android App** dialog, **Use transit node** controls whether
transit is attempted. Enter a custom hostname and its FIPS public key (npub)
to use that node instead, or leave a port blank to skip that transport. Save
before generating the pairing QR. The QR shares the selected peer key and
endpoints with the phone. Scan a new QR after changing transit settings to
update an existing phone. The host asks its local FIPS daemon to connect,
preferring UDP and trying TCP on the next one-minute check if still disconnected.
Use `fipsctl show peers` to confirm host peering and the phone's
connection history to see which path worked.

The phone checks the paired server over pinned TLS before opening the UI;
an authentication or certificate rejection stops the attempt. After switching
networks with the app open, tap **Connect** to reselect a path. The card stays
pinned above the composer as the timeline scrolls. Its copy toolbar button
works even when minimized and exports the full retained history (up to 1,000 events), including
previous launches, timestamps, elapsed times, and fallbacks. The history is
stored on the phone and remains available when all paths fail.
Use **Clear history** inside the expanded history to remove saved diagnostics
without disconnecting. If first pairing times out on Wi-Fi, try putting both
devices on the same access point and scan a fresh QR.
Close the card with **×** to reclaim chat space and reopen it from **Account
menu → FIPS connection**. Closing the card does not disconnect FIPS.

On connect, the Android wrapper checks the paired desktop's icon archive over
FIPS. It downloads one ZIP of built-in and installed plugin icons when the
checksum changes, verifies it, and replaces the cached archive. This works
independently of **Update UI**. The previous archive remains available offline
or if a download fails, until Android clears the cache. Icons that are neither
cached nor bundled have a default placeholder.

The debug candidate supports the command WebSocket and authenticated reads of
`/api/health` and `/api/commands`. Uploads and additional HTTP routes are not
yet wired. Nostr signing
features still require a signer. See the [plan](IMPLEMENTATION_PLAN.md) for
physical-device verification status.

## Same-machine Docker transport check

This runs the upstream Linux FIPS CLI on a separate TUN interface. It verifies
the Mac's UDP transport and AppWeaver HTTP listener independently of Android.
Start an isolated AppWeaver instance on an unused port, bound to the exact FIPS
IPv6 address from `fipsctl show status`. A fresh checkout without bot credentials
starts the setup web server, which serves the real `/api/health` without loading
plugins. For a configured instance, set `BOT_DISABLED_PLUGINS=fips,teams-todo`
in its startup environment to skip those plugins; no registry regeneration is
needed. This does not affect the native FIPS daemon.

On Docker Desktop for Mac, dial the host through `host.docker.internal`:

```sh
docker build --platform linux/amd64 -t appweaver-fips-probe \
  -f apps/android/Dockerfile.probe apps/android
docker run --rm --device /dev/net/tun --cap-add NET_ADMIN \
  appweaver-fips-probe "$DESKTOP_NPUB" host.docker.internal:2121 6662
```

Use the Mac's configured UDP port and the isolated instance's HTTP port in the
command. The probe logs its mesh route, HTTP response, and FIPS diagnostics. A
physical phone instead uses the Mac's actual LAN IP and the instructions below.

### Alpine Companion listener probe

On Docker Desktop x86-64, the verified probe ran the daemon in a container with
`/dev/net/tun` and `NET_ADMIN`. An Alpine AppWeaver container shared its network
namespace and control socket and ran without those privileges. Alpine used
OpenSSL and the musl `fipsctl` extracted from the checksum-verified upstream
v0.5.3 x86-64 OpenWrt APK (no OpenWrt services or install scripts). With an
in-memory device registry, the actual Companion listener bound to the mesh
IPv6 address and served its UI manifest over TLS: HTTP 401 without a device
proof and HTTP 200 with a valid proof. A subsequent physical-phone test against
the isolated AppWeaver 15.4.2 Alpine Docker stack connected over both Wi-Fi and
cellular, with direct UDP via Nostr observed. That test used a local probe
deployment rather than the published image. See the
[implementation plan](IMPLEMENTATION_PLAN.md) for the remaining qualification.

## Private TCP transit on a VPS

From a Mac that already has SSH access to the Alpine VPS and passwordless
`doas` for Docker, run `bash apps/android/deploy-transit.sh USER@VPS SSH_KEY
PHONE_NPUB` from the repository root. The script reads the Mac's FIPS npub,
creates a new `~/appweaver-fips-relay` on the VPS, and refuses to overwrite an
existing deployment directory.

On an x86-64 VPS with Docker, copy `Dockerfile.probe`,
`Dockerfile.probe.dockerignore`, `probe.sh`, and `transit.yaml` into one
directory. From that directory, build with
`docker build --platform linux/amd64 -t appweaver-fips-probe -f Dockerfile.probe .`.
Set `DESKTOP_NPUB` and `PHONE_NPUB` to the full public FIPS keys before running
the commands below. Use an unused TCP port and allow it in the VPS firewall.
The Mac and phone both dial out to the VPS; the AppWeaver listener stays on
the Mac's FIPS IPv6 address.

```sh
: "${DESKTOP_NPUB:?Enter the Mac FIPS npub}" "${PHONE_NPUB:?Enter the phone FIPS npub}"
mkdir -m 700 fips-transit-state
cp transit.yaml fips-transit-state/fips.yaml
printf '%s\n' "$DESKTOP_NPUB" "$PHONE_NPUB" > fips-transit-state/peers.allow
printf 'ALL\n' > fips-transit-state/peers.deny
docker run -d --name appweaver-fips-transit -p 8443:8443/tcp \
  --mount "type=bind,src=$PWD/fips-transit-state,dst=/etc/fips" \
  --entrypoint /usr/local/bin/fips appweaver-fips-probe -c /etc/fips/fips.yaml
docker exec appweaver-fips-transit fipsctl -s /tmp/fips-transit.sock acl show
docker exec appweaver-fips-transit fipsctl -s /tmp/fips-transit.sock show status
```

The state directory holds the relay's private `fips.key`; keep it private and
preserve it to retain the relay's npub. Confirm ACL enforcement is active with
default deny and the two expected allow entries.

From the Mac, run `fipsctl connect "$VPS_NPUB" "$VPS_HOST:8443" tcp`.
Check `fipsctl show peers` on the Mac and the VPS. Once the Mac has a connected
TCP peer, select **TCP transit** in the APK and enter the same VPS npub and
endpoint as the transit peer. Keep the Mac's npub and AppWeaver port as the
probe destination. Try Wi-Fi, then cellular, and check both links on the VPS.

## Physical-device transport probe

Use a dedicated test AppWeaver instance with no production credentials. Bind
its web listener to the Intel Mac's **FIPS IPv6 address**, never to all interfaces.
Confirm the listener serves the real `/api/health` route. Obtain the desktop
npub from `fipsctl show status`. See the upstream [test-mesh setup](https://github.com/jmcorgan/fips/blob/v0.5.3/docs/tutorials/join-the-test-mesh.md)
for the Mac's UDP test-mesh connection.

1. Install `app-debug.apk` on an ARM64 Android device. Open **AppWeaver FIPS
    Probe**, enter the desktop npub and AppWeaver port, and check that the
    derived **Desktop mesh IPv6** matches the Mac's `ipv6_addr`. Tap **Use FIPS
    test mesh** to force UDP via `test-us01`. To test TCP separately, select
    **TCP transit** and enter a compatible peer's npub and endpoint.
2. Connect the Mac to the same test mesh, tap **Start VPN**, approve Android's
    VPN dialog, then tap **Probe /api/health**. **VPN: Active** means the local
    tunnel is up; it does not imply a connected peer or successful request.
    Each probe uses the current AppWeaver port; changing the port does not
    require stopping the VPN. Use **Copy last probe log** to share the URL,
    transport, HTTP result or error, elapsed time, and TUN counters. Verify the
    transit path from FIPS diagnostics on the Mac.
3. Repeat the test-mesh UDP probe on cellular with Wi-Fi off. To verify TCP
   with UDP blocked in a controlled network, switch both devices to the
   [private TCP transit](#private-tcp-transit-on-a-vps) setup first. For a separate
   LAN check, stop the VPN and select **Direct LAN UDP** with the Mac's LAN endpoint.

The probe sends a single unauthenticated cleartext HTTP request to the selected
mesh IPv6 address and does not follow redirects. It uses a disposable,
app-private FIPS identity. If shutdown stalls, the Start/Stop control becomes
**Force stop VPN** after 18 seconds. It terminates only the VPN worker process.
QR enrollment, device credentials, the WebView, and
automatic transport selection are later work.

### QR import and direct UDP via Nostr

With `fipsctl`, `jq` and `qrencode` installed on the Mac, run
`bash apps/android/peer-qr.sh 6662` from the repository root. You can pass a LAN
endpoint like `192.168.0.102:2121` as the second argument. **Scan peer QR**
previews the public desktop npub, AppWeaver port and optional LAN endpoint.
Apply imports the settings without starting the VPN or granting access.

For the cellular direct test, add the phone's FIPS npub to the Mac daemon's
`peers` with `via_nostr: true`, `connect_policy: auto_connect`, and a UDP
address of `nat`. Enable `node.rendezvous.nostr` with `policy: configured_only`
and `advertise: true`; on the Mac UDP transport set `advertise_on_nostr: true`
and `public: false`. Restart the Mac's FIPS daemon to apply the settings.
On the phone select **Direct UDP via Nostr**, turn off Wi-Fi, start the VPN,
and probe `/api/health`. Verify that the Mac reports the phone itself as a
connected UDP peer. The APK reports the selected path and configured first hop;
its log is not a per-packet route trace.

### ADB transport runner

The debug APK includes an instrumentation runner that starts the same VPN
worker and calls the same health probe as the UI. Import the peer settings and
approve Android's VPN prompt once in the app before running it. Instrumentation
restarts the probe process, so run it separately from an interactive VPN session.
It does not change the saved transport settings or the phone's network settings.

```sh
adb shell am instrument -w -e command network org.appweaver.probe/.ProbeInstrumentation
adb shell am instrument -w -e mode tcp -e warmup_ms 5000 org.appweaver.probe/.ProbeInstrumentation
# Turn off Wi-Fi and confirm mobile data is available before running this:
adb shell am instrument -w -e mode nostr -e network cellular -e warmup_ms 25000 org.appweaver.probe/.ProbeInstrumentation
```

Read the `probe_json` instrumentation result and check `ok` instead of relying
on the ADB exit status. It reports the requested transport, observed physical
networks, HTTP result, timing, TUN counters, and VPN cleanup outcome. The
runner defaults to saved settings; `desktop`, `port`, `lanEndpoint`,
`tcpEndpoint`, and `transit` override them for one run. Use `mode=lan` for
direct LAN UDP (and optionally `network=wifi`). For direct cellular UDP, check
the Mac's `fipsctl show peers` while the test runs; the phone's selected mode
alone does not prove the direct path established.

### Emulator automation

An Android SDK emulator with a matching APK ABI can be driven with `adb` plus
UI Automator or Appium. A scripted run can install the APK, accept VPN consent,
import a QR using a virtual camera scene, probe a reachable fixture, and check
Start/Stop and worker recovery. The current build is ARM64-only; on Intel use
an x86-64 debug build with an x86-64 JNI library, or an ARM64 emulator runner.
The emulator's host NAT is not the phone carrier's NAT; use a physical device
on that carrier for the direct UDP acceptance check.
