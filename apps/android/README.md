# AppWeaver Android Companion (Beta)

Use your AppWeaver workspace from your phone, at home or away. The companion
connects to an AppWeaver instance you already run on a computer or server.
You’ll need an ARM64 Android phone and access to that instance as its owner.
You don’t need to make AppWeaver public or set up router port forwarding.

## Pair and connect the companion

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

## Update or unlink the app

- **Update the app:** Get the recommended APK from **Account menu → Android
  App** and install it over your current copy to keep your pairing. The panel
  links to a newer APK when GitHub has one. Starting with APK 0.1.19, the
  phone's **FIPS connection** panel also shows **Download APK** when a newer
  signed release is available. The link opens in your browser; install the
  download through Android. The phone prefers the APK's built-in UI when it is
  newer than its cached host UI.
- **Update the interface:** If the phone offers **Update UI**, tap it to refresh
  the interface from your host. This is separate from installing a new APK.
  If the host has a newer checkout, the desktop **Android App → Companion UI**
  section shows whether to **Build UI** or restart before reconnecting the phone.
  If the download fails, copy the history from **FIPS connection** to share the
  failure details. The current interface stays in place.
- **Unlink a phone:** In **Account menu → Android App**, select it under **Linked
  phones** and choose **Remove linked phone(s)**. It must pair again to reconnect.

See the [Android Companion development guide](DEVELOPMENT.md) for build,
release, and transport diagnostics.
