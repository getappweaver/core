# AppWeaver Android Companion (Beta)

Use your AppWeaver workspace from your phone, at home or away. The companion
connects to an AppWeaver instance you already run on a computer or server.
You’ll need an ARM64 Android phone and access to that instance as its owner.
You don’t need to make AppWeaver public or set up router port forwarding.

## Pair and connect the companion

Starting with the APK? Download it from the [Android Companion page](https://getappweaver.com/android/).
On an unpaired phone, **FIPS connection → Install AppWeaver** opens the
[host install guide](https://getappweaver.com/install/) in your browser. Run the
installer on your host computer, then follow the steps below. Tap **Already
installed** to hide the hint on this phone.

1. **Set up FIPS on the AppWeaver host.** In AppWeaver’s web interface, open
   **Account menu → Android App → Set up FIPS**. Follow the instructions for
   the machine running AppWeaver. Once FIPS is running, restart AppWeaver
   manually and return to **Android App**.
2. **Install the Android app.** Use the download link or download QR in
   **Android App** to get the recommended APK. Open the downloaded file on
   your phone and follow Android’s installation prompts. Only install an APK
   from the AppWeaver release linked by the dialog.
3. **Pair your phone.** In **Android App**, choose **Generate pairing QR**.
   Open the Android app and tap **FIPS connection → Scan (New)**. Scan the
   pairing QR and allow Android’s VPN request if prompted. The VPN lets the
   companion reach your AppWeaver host; it doesn’t route the rest of your
   phone’s traffic. The pairing QR expires after two minutes.

On later launches, tap **Connect** to use your saved pairing. If the pairing
button is unavailable on a plain HTTP LAN page, open AppWeaver on the host
using `localhost`, or use your existing HTTPS address.

## Connect away from home

The app tries an available local connection first, then an internet connection
directly to your host, then any enabled fallback through a FIPS transit node.
You don’t need to select a connection method on the phone.

Before relying on remote access, turn off Wi-Fi on your phone and tap **Connect**
over cellular. Leave the AppWeaver host running and online. If cellular access
doesn’t work, open **FIPS connection** and copy the connection history for
troubleshooting. If pairing fails at home, try putting both devices on the same
Wi-Fi network and generate a fresh pairing QR.

## Open widgets while chatting

Tap **Widgets** in the toolbar, or use Android's Back gesture on Companion
0.1.22 or newer. The dock slides in from the left and keeps multiple widgets
open for the current chat session. Swipe left across the dock or tap **Close**
to return to chat; the widgets stay open, and chat keeps streaming behind the
dock. Pressing Back again also dismisses the dock. Swipe along the icon row to
reach more apps; that swipe scrolls the row rather than closing the dock.

## Update or unlink the app

- **Update the app:** Get the recommended APK from **Account menu → Android
  App** and install it over your current copy to keep your pairing. The panel
  links to a newer APK when GitHub has one. With APK 0.1.20 or later, the
  phone's **FIPS connection** panel offers **Download & install** when a newer
  signed release is available. If Android asks, allow installs from AppWeaver,
  return to the panel, and tap again. AppWeaver downloads and verifies the APK;
  Android asks you to confirm the update. The phone prefers the APK's built-in
  UI when it is newer than its cached host UI.
- **Update the interface:** If the phone offers **Update UI**, tap it to refresh
  the interface from your host. This is separate from installing a new APK.
  On a connected phone, use **FIPS connection → Check host UI** to pick up a
  rebuilt bundle for the running host version without restarting the host.
  On Companion 0.1.23 and newer, the same check refreshes the phone's update
  offer without tapping **Connect** again. A newer host version still needs a
  restart. Host build and restart controls are also available on
  the desktop under **Android App → Companion UI**.
  If the download fails, copy the history from **FIPS connection** to share the
  failure details. The current interface stays in place.
- **Unlink a phone:** In **Account menu → Android App**, select it under **Linked
  phones** and choose **Remove linked phone(s)**. It must pair again to reconnect.

See the [Android Companion development guide](DEVELOPMENT.md) for build,
release, and transport diagnostics.
**Support chat:** In the Companion, choose **Account → Support Chat** or run
`/support chat` to open the public Nostr support room in Android’s system browser.
