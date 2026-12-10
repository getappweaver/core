The first idea is simple: pair the phone with the host, connect to it, and run the same AppWeaver UI I already use in my browser.

My home IP address can change, and I didn't want to open a port on my router just to reach AppWeaver from my phone.

A Cloudflare Tunnel or a private network like Tailscale or ZeroTier can get around that. I had a setup that worked with ZeroTier and a subdomain of my own, but it meant setting up the network separately, configuring the subdomain, and running ZeroTier on my phone too.

I wanted that connection to be part of pairing the Companion. I used [FIPS](https://github.com/jmcorgan/fips) to give the phone and host a way to find each other and try a direct connection, without asking me to run a separate networking app on the phone.

Since AppWeaver already uses Nostr, there is an easy distinction to miss here. FIPS can use Nostr for rendezvous: helping the peers find each other. The actual AppWeaver traffic goes over the FIPS connection. My chat and workspace files aren't sent through Nostr relays as part of that connection.

## Finding the host and trusting it are different things

I scan a pairing QR code from AppWeaver. After pairing, the phone checks the host's TLS identity, and the host checks a request proof signed with a key kept in Android Keystore. If I lose the phone, I can revoke that device without unpairing another one.

In the browser, AppWeaver can authenticate HTTP requests with signed Nostr events (NIP-98). That works fine there. On my phone, I didn't want routine requests like opening a folder or loading the next page to keep waking up Amber, my Nostr signer. With the QR pairing in place, the Companion can sign those requests itself using its device key. That saves the repeated trips to a separate app and the extra work they'd add on a battery-powered device.

The useful distinction is that **being able to reach the host doesn't give you access to the workspace**. FIPS provides the connection. AppWeaver decides which phone it trusts over that connection.

## Why did File Tree get stuck?

This was the most surprising part for me. I opened File Tree on the phone, and it sat there loading. The host logs showed that the response was **36 MB**. I had asked to see one directory, and AppWeaver was trying to send a whole tree.

It didn't just send file and folder names. The widget is described as JSON, and the host had already built the controls for rows I hadn't opened. As an example, a row could carry its own hidden Rename form. Hidden in the UI still means present in the response.

The WebSocket reported backpressure. That means the host was trying to send data faster than the connection could carry it, so some of the data had to wait in a queue. Chat used the same WebSocket, so a short reply could get stuck behind that big widget response. The socket later closed, but the backpressure log alone doesn't tell me why. I've added logs for how much data is waiting and when the socket can write again.

## What does the phone actually need to open a folder?

It needs the first page of the current directory. If I expand a folder, it needs the first page of *that* folder. If there are more entries, I can ask for them.

I borrowed an idea from [htmx](https://htmx.org/): when I expand a folder, ask the server for just that folder's entries and put them under the folder I opened. htmx usually gets HTML back. AppWeaver gets JSON that its existing widget renderer already knows how to display.

The initial view still comes over the WebSocket. When I expand a folder or tap **Load more**, the phone makes a separate authenticated HTTPS request over FIPS. If that request fails, I can retry it without reopening File Tree.

Here's what I saw on the paired phone over my local network:

| Response | Size |
| --- | ---: |
| Old recursive File Tree | 36 MB |
| First view with paging | 159 KB |
| Four follow-up requests | 7–39 KB each |

The new first response still reported backpressure, but it arrived, and expanding folders felt fast. Those numbers are from the paging change, before I changed how the forms were sent.

## Why send a Rename form for every file?

Before, every row carried its own hidden Rename form with the file path and current name already filled in. The row's **Rename** action used `targetId` to show that particular copy. So even if I never renamed anything, the host sent the same form over and over.

Now every row uses the same `targetId` to open one shared Rename form. The change was to let the action pass values when it opens the form: the path tells the Rename command which file to change, and the current name fills in the field I can edit. Opening the form happens on the phone; the command runs only when I submit it. Delete, Create file, and Create folder each have a shared form too.

## Does the same idea work for Todo?

I used the same approach to load large Todo lists a page at a time. Todo still decides how to apply status filters, order the items, and group subtasks. The renderer puts later pages or subtasks where they belong. I still need to try this on a paired phone.

## Where I am now

File Tree was the first widget I switched to loading in pieces, and the improvement was easy to see. I still want to check what happens to chat while a page is slow to load and how the widget recovers if the connection drops halfway through.

The part I find interesting is that opening an ordinary folder made me look at how AppWeaver builds its UI. FIPS gave me a way to reach the machine I already use. File Tree showed me how much I was sending before the phone needed it.

If you want to try it with your own host, the [AppWeaver Android Companion page](https://getappweaver.com/android/) has the APK and setup instructions.
