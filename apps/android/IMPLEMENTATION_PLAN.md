# Android FIPS wrapper: implementation plan

**Status:** The ARM64 debug probe has verified LAN UDP, cellular direct UDP,
and private TCP transit on a physical phone. The debug companion implements QR
enrollment and an authenticated transport. The v0.1.6 debug APK passed signature
verification and installed on the Samsung over ADB. Live command execution and
signer-free reconnect over FIPS are pending physical-device verification.

## Scope

Link Android phones to one AppWeaver instance on an Intel Mac. The owner opens
**Account menu → Android App** in the server's web UI, scans once from **Scan (New)**, and can then reconnect
from home Wi-Fi or cellular without a Nostr signer for ordinary AppWeaver access.
Pairing itself can happen across networks whenever the phone has a route to the
Mac. Features that sign Nostr events as the owner still need a signer. Existing
browser NIP-98, CLI, and DM authentication stay in place.

Use one pinned [`jmcorgan/fips`](https://github.com/jmcorgan/fips) release for
the Android engine and desktop daemon. Start with `v0.5.3`, which has an
[Intel macOS package](https://github.com/jmcorgan/fips/releases/tag/v0.5.3).
The desktop uses the upstream binary for this release; embedding the crate in
Bun and qualifying other desktop architectures are later decisions. No Caddy,
public AppWeaver URL, or router port forward is required. Keep the existing
TypeScript FIPS plugin for [app-to-app peer capabilities](../../docs/PEER_CAPABILITIES_IMPLEMENTATION_PLAN.md);
the wrapper does not depend on it.

## Monorepo layout

| Path | Responsibility |
| --- | --- |
| `apps/android/` | Standalone Gradle project, wrapper build and release instructions, and this plan. Keep Android tooling out of the normal Bun install. |
| `apps/android/app/` | Kotlin WebView shell, QR scan, `VpnService`, Android Keystore, and per-device connectivity settings. |
| `apps/android/native/` | Rust `cdylib` and thin JNI adapter around pinned `fips-mesh`; own TUN packet pumping and node lifecycle here. |
| `src/web/` and `src/core/` | Generic device enrollment and request authentication, authorized-device persistence, revocation, and listener integration. No plugin imports. |
| `web/` | Shared AppWeaver client, local link/unlink UI, and generic transport adapter. The APK bundles a build of this client. |

New code directories are created in their respective phases. Commit Gradle
wrapper files and the Rust lockfile when scaffolding lands. Build the APK as a
separate job/artifact, so ordinary server and web development do not require
Android tooling. Do not vendor the macOS executable in Git.

## Network and authentication decisions

- Prefer direct LAN UDP, then Nostr-assisted UDP traversal across networks.
  Use native FIPS TCP transit when direct UDP fails; the public test mesh is
  the prototype default. The phone and the Mac independently choose **Default**,
  **Custom** (endpoint and FIPS public key), or **Off**. Different transit peers
  are fine if they route to one another. A QR hint must not override local
  settings. Check operator policy and real-carrier performance before declaring
  the [public test mesh](https://github.com/jmcorgan/fips/blob/v0.5.3/docs/tutorials/join-the-test-mesh.md)
  a public-release default. No AppWeaver-operated transit is required.
- The Mac's mesh listener exposes only the intended AppWeaver routes. A mesh
  connection, transit peer, or loopback forwarding hop never implies AppWeaver
  authorization. Keep existing web access and setup paths separate.
- The authorized UI on localhost or HTTPS issues an expiring, single-use QR with server identity,
  endpoint information and a random enrollment secret. Verify the server before
  submitting the secret; a concrete starting point is a mesh-only TLS listener
  in AppWeaver with its server key pinned by the QR. This needs no public CA or
  proxy. Only enrollment is available before device authorization. Redeem the
  secret and record the phone's public key atomically after proof of possession.
- The phone's app-auth key lives in Android Keystore; its private key never
  leaves the device. The server stores the public key in the device registry.
  The QR secret is not a reconnect credential. Authenticate each WebSocket
  with a fresh, single-use challenge and sign HTTP requests with replay
  protection, binding the proof to the server, method, target and request body
  where applicable. Decide the exact proof formats before shipping the protocol.
  No reusable bearer token. Up to 16 phones can enroll, each with its own key.
- Removing a device rejects future device proofs and closes its active sockets.
  Once paired, LAN reconnect and ordinary AppWeaver authentication must work
  without public relays, transit, or internet access.

## Phases and exit criteria

- [ ] Verify the Android-only timeline connection widget while disconnected:
  scan, connect using the saved pairing, and copy the full retained diagnostics
  after a failed attempt and after relaunch. The companion uses the bundled
  timeline for connection controls; Android still owns the scanner and VPN prompt.
  The v0.1.8 debug APK built and passed APK signature verification. On-device
  interaction and persistence checks are pending.
- [ ] Verify that the FIPS connection card stays pinned above the composer after
  login and timeline autoscroll, and that the standard copy toolbar button is
  available both expanded and minimized.
  The v0.1.9 debug APK built and passed signature verification; the on-device
  layout and copy checks are pending.
- [ ] Verify closing the pinned FIPS card reclaims timeline space and that the
  Android account menu reopens it without interrupting the current connection.
  The v0.1.10 debug APK built and passed APK signature verification; the
  close/reopen flow still needs verification on the phone.

- [ ] Verify automatic transport fallback on the physical phone: **Connect to
  server** checks the pinned server over LAN UDP when eligible, then Nostr/STUN
  UDP, then configured TCP transit. Exercise failed-path rollover, and verify
  that switching networks and tapping Connect replaces an incompatible running
  tunnel. Background handoff of an already-open WebView session remains separate.
  The v0.1.7 debug APK built and passed signature verification; phone rollover
  has not yet been exercised. The user confirmed pairing, reconnect without a
  new QR, and a cellular connection after manually restarting the tunnel.

### 1. Prove the FIPS transport

- [x] Define the reusable SDK/NDK and Rust builder in [Dockerfile](Dockerfile)
  and document the intended ARM64 build commands.
- [x] Build the Linux x86-64 image and verify its tools as a non-root user:
  JDK 17, Android SDK platform 35 and `aapt2`, NDK r28c's Android ARM64/API 26
  compiler, Rust 1.94.1 with the Android ARM64 target, and `cargo-ndk` 4.1.2.
- [x] Build a minimal ARM64 debug APK and pin the upstream engine, Rust
  toolchain, and Android build inputs. Use a narrow Android VPN: the desktop's
  mesh address only, no default route or DNS override. Rust owns the packet
  pumps; keep network traffic out of JNI control messages. Upstream's
  [`enable_app_owned_tun()`](https://github.com/jmcorgan/fips/blob/v0.5.3/src/node/mod.rs)
  returns channels; it does not take the Android TUN descriptor.
  Verified the APK contains the ARM64 JNI library and passed Android SDK
  signature and ZIP alignment checks. The probe uses manual Direct LAN UDP or
  TCP transit modes; automatic path selection remains unverified and unimplemented.
- [x] Verify the same-machine direct UDP baseline from Docker Desktop with FIPS
  v0.5.3 to the existing Mac FIPS v0.5.1 daemon. Using
  `host.docker.internal:2121`, the Linux client established a FIPS session over
  `fips0` and received HTTP 200 from the isolated, plugin-free AppWeaver instance
  on its mesh IPv6 address (port 6662). Dialing the Mac's LAN IP from Docker
  timed out; the phone's LAN path and Android VPN are separate checks.
- [x] Rebuild the debug probe with explicit VPN state, one Start/Stop control,
  the current port for every probe, copyable diagnostics, a test mesh preset,
  and scrolling content that accounts for system insets. Verified the v0.1.1
  debug APK's signature, alignment, and packaged ARM64 library.
- [ ] On a phone, confirm the probe uses a changed port without restarting the
  VPN, transport edits take effect after Stop/Start, and the probe log can be
  copied.
- [x] Reach the isolated `/api/health` from a physical phone using direct LAN UDP.
- [x] Rebuild with native shutdown deadlines and a separate derived desktop
  IPv6 label. Verified v0.1.2 debug APK signature, alignment, and ARM64 JNI
  packaging.
- [ ] Fix the Android VPN shutdown stall. On v0.1.2 the deadline reports the
  stall, but the user still has to force-stop the app. Verify stop/start on a
  phone with and without a connected peer.
- [x] Build v0.1.3 with manual native **Direct UDP via Nostr**, public
  peer-settings QR import, copyable path diagnostics, and a **Force stop VPN**
  fallback targeting the separate VPN process. APK signature, alignment, and
  ARM64 JNI packaging verified.
- [x] Add AndroidX Core to v0.1.4 to fix the scanner startup crash. The debug
  APK built, passed signature verification, and was installed over ADB. The
  user reported scanning a configuration and probing the imported target.
- [ ] Verify **Force stop VPN** on Android, including that the app stays open
  and can start the VPN again after killing a stalled worker.
- [x] Verify direct UDP from Android on cellular and recheck LAN and TCP. With
  Wi-Fi off and validated mobile data, Nostr/STUN mode (no transit peer on the
  phone) returned HTTP 200 in 142 ms after a 20-second warm-up, with 4 TUN
  packets each way. The Mac independently reported the phone as a connected
  UDP peer during the run. On Wi-Fi, direct LAN returned HTTP 200 in 52 ms
  and private TCP transit returned HTTP 200 in 675 ms with warm-up.
- [ ] Measure direct cellular UDP reliability across repeated cold starts.
  Earlier ADB runs returned HTTP 200 once in 980 ms and timed out once with
  4 TUN packets out and 0 in. The confirmed direct path is not yet a reliable
  reconnect guarantee.
- [x] Confirm the Mac authenticates to public `test-us01` on UDP 2121
  (186 ms RTT); its TCP 443 attempt opened a socket but did not authenticate.
- [x] Implement UDP-first fallback: the host maintains a UDP link to `test-us01`;
  Android tries it after direct UDP and before configured TCP. ARM64 companion
  debug APK v0.1.13 built and its signature verified.
- [x] Add desktop **Use transit node** settings and include the saved peer and
  ports in new pairing QRs. Linked phones can scan a new QR without creating
  a duplicate registration. ARM64 debug APK v0.1.14 built and signature verified.
- [ ] Verify saving and reloading transit settings and refreshing an already
  linked phone. Confirm custom UDP then TCP, public fallback when using the
  defaults, and direct-only operation after disabling transit and rescanning.
- [ ] With Wi-Fi off and direct UDP unavailable, verify Android selects mesh
  UDP and completes an authenticated AppWeaver request. Verify that automatic
  host peering restores the link after loss.
- [x] Add the [debug-only ADB transport runner](DEVELOPMENT.md#adb-transport-runner).
  Built, installed, and invoked it on the Samsung: it started the VPN, returned
  structured HTTP and TUN diagnostics, and stopped the worker without UI input.
- [x] Prepare [private VPS TCP transit](DEVELOPMENT.md#private-tcp-transit-on-a-vps).
  Verified local Docker startup, TCP listener, and default-deny ACL with both
  test identities. The public test peer never completed its TCP handshake
  from either the Mac or the VPS.
- [x] Deploy the private relay to the Alpine VPS and confirm a Mac-to-VPS
  FIPS TCP handshake. Both ends reported the authenticated TCP peer on the
  `vm-2185.lnvps.cloud:8443` link, and the isolated AppWeaver health endpoint
  on port `6662` still responded locally on the Mac's mesh address.
- [x] Authenticate the physical phone against the private VPS relay and reach
  AppWeaver over Wi-Fi and cellular. The APK reported TCP transit and HTTP 200
  in 655 ms on Wi-Fi and 764 ms on cellular (Wi-Fi off), with 4 TUN packets
  sent and 4 received on each run. The relay reported both devices connected
  over TCP.
- [x] Recheck TCP transit with v0.1.4 and the imported settings. The user run
  timed out with 4 TUN packets out and 0 in. At follow-up the desktop health
  endpoint responded locally, but the relay saw only the phone. Reconnecting
  the desktop with `fipsctl connect` restored both authenticated TCP links.
  Replaying the same probe over ADB without restarting the phone VPN returned
  HTTP 200 (`ok: true`, version `14.29.2`), with 4 additional TUN packets in
  each direction.
- [ ] Provision a physical phone and Intel Mac with upstream FIPS and a
  mesh-only, isolated AppWeaver listener. With outbound UDP blocked on the
  phone, reach the actual `/api/health` endpoint and record evidence of native
  TCP transit. Remove the transit route and verify the request fails under the
  same conditions. Do not use real credentials for this debug probe.
- [ ] Verify direct LAN reachability with public connectivity off, and recovery
  after switching between Wi-Fi and cellular with the VPN left running. Record
  the selected path and time to reconnect; a ping alone does not pass this phase.
- [x] Qualify the Companion listener in disposable Alpine x86-64 Docker.
  The upstream musl `fipsctl` reached the FIPS daemon through a shared socket,
  and the real listener generated TLS and served the UI manifest to a synthetic
  linked device (HTTP 200; unsigned requests returned 401).
- [x] Add pinned musl `fipsctl` and OpenSSL to `Dockerfile.alpine`. Verified
  the dependencies in a local derivative and ran AppWeaver 15.4.2 with the
  FIPS sidecar; the Mac reached its mesh HTTPS listener, which returned 401
  for an unauthenticated UI manifest request.
- [x] Verify physical-phone pairing and connectivity against the isolated
  AppWeaver 15.4.2 Alpine Docker stack. The phone connected on Wi-Fi and on
  cellular; direct UDP via Nostr was observed.
- [x] Document opt-in FIPS setup for [native Alpine](../../docs/ALPINE_SETUP.md#optional-android-companion-over-fips)
  and [self-managed Alpine Docker](../../ALPINE_DOCKER.md#android-companion-over-fips),
  including the separation from LNVPS managed web ingress.
- [ ] Follow up after publication: verify the new image digest and seed revision,
  open chat, apply a Companion UI update, and reconnect after a container
  restart without re-pairing. These are separate from the local connectivity result.

#### LNVPS managed catalog (deferred)

Keep [LNVPS PR #397](https://github.com/LNVPS/api/pull/397) web-only. Revisit
managed Companion support after that PR merges; the self-managed Alpine setup
does not depend on this work.

- [ ] Ask LNVPS whether the operator can provision a per-deployment FIPS sidecar
  in the same pod as AppWeaver. The current operator creates a separate pod per
  catalog service. Grant only the daemon `/dev/net/tun` and `NET_ADMIN` through
  an operator-controlled policy; keep AppWeaver unprivileged.
- [ ] Share the daemon's control socket with AppWeaver's runtime UID and persist
  a unique FIPS identity per deployment in daemon-only storage. Verify AppWeaver
  discovers the daemon and binds to the mesh address without customer host setup.
- [ ] Verify transit reachability from the pod and a physical phone, then check
  direct UDP against LNVPS NAT and network policy. Evaluate raw UDP exposure only
  if needed for the daemon's transport. Keep Companion HTTPS mesh-only, and
  verify that the phone reconnects after pod replacement without re-pairing.

#### Companion launch page

- [x] Verify the homepage announcement and dedicated `/android/` page in the
  static landing build, including discovery in the sitemap and the setup-guide link.
- [x] Add a GitHub APK download button, an `/install/` host guide reusing the
  landing install commands, and a dismissible install hint for unpaired phones.
- [x] Confirm both landing routes build and the fallback GitHub release has
  the signed APK assets. Web client TypeScript and targeted ESLint pass.
- [ ] Verify install-guide handoff, persistent dismissal, and auto-hide after
  pairing on a phone with the signed 0.1.21 APK.
- [ ] Replace the launch illustration with a real Companion screenshot from a
  clean demo workspace when available.

### 2. Enroll and revoke a linked device

- [ ] Qualify the optional **FIPS for Android Companion** Setup card on a fresh
  host. The Android dialog links to this section, which provides read-only host
  diagnostics, upstream installation guidance, and a copyable configuration
  prompt. Automatic service installation and end-to-end cellular checks are
  not part of this flow.
- [x] Include host diagnostics and a permission-aware backup and edit workflow
  in the copyable prompt. Explain automatic persistence in `fips.key` and how
  to redact an inline `nsec` for sharing while preserving it in the live config.
- [x] Generate the Android README in the landing docs and link the Setup prompt
  to its pairing section. Verified the landing build and confirmed the release
  workflow and Gradle configuration are referenced as text, not copied as assets.
- [x] Make the published Android README a user guide for installation, pairing,
  cellular use, and updates. Move build and diagnostic details to
  [DEVELOPMENT.md](DEVELOPMENT.md) and verify both pages generate.
- [x] Replace companion environment overrides with automatic FIPS discovery,
  generated TLS, a remembered listener port (6663–6672), and an authenticated
  Setup toggle applied on manual restart. The Android App dialog owns transit.
- [ ] Verify disabling and re-enabling Companion through Setup, and occupying
  the preferred port to verify fallback, the QR's actual port, and reuse on
  the next restart.

- [ ] Verify config-free onboarding on the physical phone: discover the existing
  daemon with `fipsctl`, provision persistent TLS, generate the owner QR, and
  connect from the Android launcher without manually starting the VPN. Managed
  installation of the desktop FIPS daemon on a fresh machine remains follow-up.
  Verified discovery on the Mac (including the active LAN UDP endpoint) and
  generation and reuse of a certificate for the detected mesh IPv6 in an isolated
  directory. The desktop server restart and owner-to-phone QR flow are pending.

The debug candidate has the localhost owner modal, opt-in mesh TLS listener,
two-minute enrollment ticket, certificate pin, Android Keystore key and device
registry. Enrollment, revocation, and negative paths still require phone checks.

- [x] Add download link and QR selection to the desktop **Android App** modal:
  recommend the newest stable APK release at or below the running desktop
  version, with a separate desktop update hint if a newer pair exists. Show the
  release QR centered above its link, center the pairing QR, and emphasize the
  three step numbers: FIPS setup, APK installation, and pairing.
- [x] Add a linked phones list to the modal with device model, link time, last
  authenticated command connection, and removal of selected devices. Preserve
  existing authorizations when moving from one phone to multiple phones.
- [ ] Verify two phones independently, including migration of an existing
  pairing, timestamp persistence, and selective revocation while both are
  connected. Confirm the remaining phone stays connected and the removed phone
  cannot reconnect until it pairs again.
- [ ] Add the local-owner QR action behind **Generate pairing QR**, Android scanning, authenticated bootstrap,
  one-time redemption, and persistent device registry. Validate first pairing
  both on the LAN and via cellular, including reaching enrollment before the
  phone has a device authorization record.
- [x] Focus and scroll the pairing QR into view after it loads in the desktop
  **Android App** dialog.
- [ ] Investigate first-use camera permission and scanner orientation. The
  release APK briefly displayed the scanner in landscape while held upright,
  then returned to portrait after camera permission was granted. Check whether
  this is related to the first pairing attempt stalling before QR redemption.
- [x] Keep the scanner in portrait and restore the pending connection if
  Android recreates the activity while the VPN consent dialog is open.
- [x] Add a same-access-point troubleshooting hint when all connection paths
  fail during pairing. The `v15.1.0` release APK paired when both devices used
  the same access point, after LAN and Nostr UDP timed out with the Mac on the
  extender and the phone on the main router. The cause of the cross-AP failure
  has not been confirmed.
- [ ] Add device auth to the approved HTTP and WebSocket surfaces. Verify that
  a reused or expired QR cannot enroll a phone, an unpaired mesh peer cannot use
  the API, and replayed proofs are rejected. Verify revocation from the local UI
  both disconnects the phone and prevents a fresh authenticated request.

### 3. Run the shared AppWeaver client

- [x] Build the Piper timeline playback bridge for Companion 0.1.27:
  paired-only synthesis, bounded in-memory WAVs, and reuse of `/media/` playback.
  Targeted ESLint, the Companion UI bundle, and the unsigned release APK build passed.
- [x] Confirm timeline speech on a paired phone after manually enabling Piper.
- [x] Verify on a paired phone that Piper becomes ready automatically after the
  UI update and that tapping the timeline speaker starts playback.
- [ ] Verify pause, resume, reset, sentence seeking, and playback of a second
  card on a paired phone. Confirm desktop Piper and Companion file playback
  still work.
- [x] Reuse the desktop widget dock as an Android slide-over; keep chat mounted
  and preserve open widgets when dismissed. Provide toolbar and swipe controls.
- [x] Route Android system Back to the dock over the existing WebView bridge,
  retaining stock Back behavior for UI bundles that do not register a handler.
  The Companion UI and unsigned ARM64 release APK (0.1.22, versionCode 23)
  built successfully; the APK contains the bundled UI and FIPS JNI library.
- [ ] Qualify one signed APK on a paired phone: open with Back, dismiss with a
  left swipe, reopen multiple widgets during a streaming reply, and check that
  the keyboard dismisses before Back reaches the dock.
- [ ] On a paired phone after applying the host UI update, confirm the compact
  icon strip stays on one row, offscreen apps are reachable by scrolling, and
  swiping the strip does not close the dock.
- [x] Refresh the running host's same-version bundle and the phone's update
  offer from **Check host UI**, without restarting or reconnecting. Targeted
  host lint and Android release Kotlin compilation passed.
- [ ] On a paired phone, verify a same-version rebuild appears after **Check
  host UI** while chat stays connected, and a newer host version still prompts
  for a restart.

- [x] Bundle `web/` assets in the APK and serve them from an isolated WebView
  origin. Built the native-target web bundle and signed ARM64 debug APK; checked
  the package contains the client HTML, JS, CSS, and FIPS JNI library without a
  service worker. The preview blocks server access until the paired transport
  is wired up.
- [ ] Provide a scoped native HTTP/WebSocket adapter to the paired endpoint;
  keep keys in native code. Preserve normal browser transport and auth. Defer
  `.fips` DNS until the literal mesh-address path works.
  The first candidate wires command WebSockets plus signed GET requests for
  `/api/health` and `/api/commands`. Other HTTP routes and uploads are pending.
- [x] Serve missing built-in and plugin icons over the authenticated companion
  connection and cache them per peer without requiring **Update UI**.
- [x] Replace individual icon downloads in the Android wrapper with a per-peer
  ZIP synced on connect, verified before replacing the old cache.
  Verified the local ZIP checksum and 20 entries; the unsigned `0.1.12`
  (`versionCode=13`) release APK built successfully.
- [x] Verify icon sync on a physical phone. The user confirmed it worked.
- [ ] Verify that reconnecting to an unchanged desktop does not download the
  icon ZIP again.
- [x] Add **Clear history** to the expanded connection history without changing
  the active connection or saved pairing.
- [ ] On a paired physical phone, cold-open the APK with the internet disconnected
  on the home LAN. Confirm authenticated HTTP, a live command stream, and WebSocket
  reconnect without signer interaction. Repeat on cellular with transit and
  include a representative upload.
- [x] Build a versioned Android-targeted UI artifact with the desktop build and
  expose its manifest and bytes only through authenticated companion requests.
- [x] Show host, checkout, and served UI versions in the Android App panel with
  owner-only build and explicit watcher restart controls, and link newer APKs.
- [x] Expose status, build, and confirmed watcher restart in the phone's FIPS
  panel using method- and route-bound linked-device proofs.
- [ ] Verify the full phone flow on a signed build: check a missing bundle,
  build, confirm restart, reconnect, and update the UI.
- [x] Stamp the bundled UI version and prefer it over an older or unversioned
  cached host UI without dropping pairing.
- [ ] Qualify build, restart, and update controls end to end. On a signed APK
  upgrade, check bundled UI precedence, pairing retention, and the same-version
  optional host UI override.
- [x] Add the native FIPS update flow: check on connect, offer **Update UI**,
  stage and verify the bundle while the current UI runs, commit only after a
  startup handshake, and retain a retry path plus the bundled recovery UI.
  The desktop companion artifact and the debug APK built successfully; the
  transfer and rollback behavior have not yet been verified on a phone.
- [x] Record failed UI download stage, safe reason, byte count, and elapsed
  time in copyable Android connection history without changing chat status.
- [x] Add allowlisted HTTP protocol failure reasons and a host-generated
  transfer ID to correlate Android history with host response preparation.
  A phone download ended at 294,912 of 1,001,673 bytes; the host prepared the
  response and later logged a 10-second request timeout, but the warning did not
  identify the request. The cause remains unconfirmed.
- [ ] In the next GitHub-built APK, verify on a linked phone that an interrupted
  download records those details and leaves the current UI and retry available.
  Match its transfer ID with the host log when response headers arrived.
- [x] Add host-side `DEBUG=1` logs for Companion command timing, response byte
  count and send status, socket lifecycle, and UI response preparation.
- [x] Correlate a File Tree stall with a 36,090,725-byte result, Bun reporting
  backpressure, and a subsequent abnormal WebSocket close. The exact close
  trigger and the UI bundle failure are still unconfirmed.
  Chat and command results shared the same upgraded `/ws` connection. A
  backpressure return means queued, not closed or delivered; the later
  159,126-byte result was also queued and did arrive. Close code `1006` alone
  cannot identify whether Bun, the phone, or the transport ended the socket.
- [x] Include buffered bytes before/after command sends and log drain events
  with the same Companion connection ID in debug mode.
- [ ] On a controlled recurrence, correlate per-connection send status,
  buffered bytes/drain, the host close timestamp, and the phone's native socket
  error. Check whether chat is delayed behind queued results. Keep this separate
  from the HTTPS UI-bundle transfer failure.
- [ ] Recover loading widgets after a socket loss with an explicit retry for
  read-only operations; never automatically replay a mutation.
- [x] Implement the authenticated [widget fragment bridge](../../docs/WEB_RENDERER.md#widget-fragment-transport)
  on the existing Companion HTTPS port, with bounded cancellable pages, a
  browser client, and native capability detection.
- [x] Queue concurrent fragment reads in the Companion UI. Targeted lint and a
  simulated bridge check verified FIFO dispatch, the two-request limit, and
  cancellation without releasing a native slot prematurely.
- [ ] On a paired phone, refresh a Todo board with several expanded branches
  and verify that all branches load without a bridge-capacity error.
- [x] Integrate the generic fragment slot and bind the File Tree pilot. The
  initial command returns one bounded page at the requested directory; later
  pages and branch reads use HTTPS with branch-local retry. The shared
  stuck-widget state after socket loss remains separate.
  A local host-side check verified `src` scope and two non-overlapping `src/web`
  pages: 156,242 bytes for the initial root and 127,906 / 68,089 bytes for the
  pages. It did not exercise the phone or the FIPS link.
- [x] Open File Tree and load branches on a paired phone over Direct LAN UDP.
  The 159,126-byte initial result reported backpressure but arrived, and four
  HTTPS fragments were 6,837–39,449 bytes. The user reported fast loading on
  both phone and desktop.
- [x] Replace repeated File Tree forms with one parameterized form per action.
- [x] Page large live Todo lists through the same read-only fragments API. Leave
  drag-to-prioritize inline so reorder still receives the complete root order.
- [x] Check generated payloads with local fixtures: File Tree has four shared
  forms and a fetched row binds its own path and name. Todo tree and flat views
  preserve row order across pages; the branch fragment returns only the scoped
  subtask and its Move form uses that subtask's ID.
- [ ] Verify File Tree form targeting (including fragment rows), and confirm
  Todo flat and tree pages preserve ordering, status filters and parent context
  on desktop and on a paired phone.
- [ ] Confirm chat stays responsive during a deliberately slow page fetch, and
  verify cancellation, retry, and compatibility with older APKs and hosts.
- [ ] Verify on a physical phone: update from a different desktop build, confirm
  the new UI survives relaunch, interrupt a download, verify startup rollback,
  reject an incompatible bridge, and confirm a different paired desktop does
  not reuse the previous desktop's UI.

### 4. Package and qualify the first release

- [ ] Document the Intel Mac FIPS binary setup and ship a signed ARM64 APK build.
  Check Android VPN consent, foreground-service lifecycle, process recreation,
  VPN conflicts, and ordinary internet access while connected.
- [x] Bundle the AppWeaver logo as the Android launcher icon in the companion
  APK (`0.1.11`, `versionCode=12`). The unsigned release APK built locally.
- [ ] Verify an in-place upgrade from the GitHub `v15.1.0` APK preserves pairing
  with the same signing key. On a phone, check the launcher icon, on-demand app
  icons before **Update UI**, offline icon reuse, first-run camera/VPN consent,
  and clearing diagnostics while connected.
- [ ] Publish the signed **AppWeaver Android Companion App** APK as a GitHub
  Releases asset and verify the desktop modal's download link.
  The release workflow builds from the release tag, signs in the
  `android-release` environment, and attaches the APK and SHA-256 checksum.
  Verified the release build locally: package `org.appweaver.android`, bundled
  web UI and ARM64 FIPS library, valid APK signature with a disposable key,
  and 16 KiB ZIP alignment. The first GitHub run reached the publish job but
  stopped because `sdkmanager` was missing. A later run with explicit Java and
  SDK setup published the APK and checksum on `v15.0.0`. Installation of that
  signed APK on the phone remains to be verified.
- [x] Configure GitHub Actions caching for Docker toolchain layers, Cargo
  downloads and compilation, and Gradle downloads. Build only on manual
  dispatch from `main` so each release can populate caches for the next one.
- [ ] Verify cache hits on a subsequent manually dispatched release and
  compare the toolchain, Cargo, and Gradle timings with the uncached run.
- [x] Add phone-side APK discovery independent of the host: publish version
  metadata from the signed APK and offer an update only for a newer
  installed-package version code. Keep the action separate from **Update UI**.
- [x] Add in-app download with progress, SHA-256, package, version, and signing
  certificate checks, followed by Android's confirmation screen.
- [ ] Verify on a signed phone build that the button appears for a subsequent
  release with all three assets, works with the paired host offline, and handles
  install permission, cancellation, and retry. Confirm that an in-place
  install preserves pairing and clears the offer.
- [x] Publish the signed ARM64 Companion APK to
  [Zapstore](https://zapstore.dev/apps/org.appweaver.android) and confirm the
  claimed listing is discoverable (0.1.21, version code 22).
- [x] Add Companion-specific listing text and pairing instructions to
  [`zapstore.yaml`](../../zapstore.yaml).
- [x] Verify the Companion summary and FIPS pairing instructions appear in the
  live Zapstore page after publishing with the existing 0.1.21 APK. The page
  also still contains Zapstore's older generated summary.
- [ ] Confirm installation and updates through Zapstore on a phone.
- [ ] Verify independent phone and desktop transit settings, including **Off**.
  Confirm the public default's availability and intended-use policy; if it is
  not suitable, document a compatible custom transit setup before release.
- [ ] Record the actual build versions, device/network matrix, selected paths,
  reconnect results, and any unmet criteria here. Revisit embedded desktop Rust,
  other OSes, and plugin migration separately after this scope is proven.
