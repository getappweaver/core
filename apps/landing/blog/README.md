# Landing blog source

Add one wrapper JSON file and one Markdown file per NIP-23 post.

```json
{
  "relays": ["wss://relay.example"],
  "markdown": "./my-post.md",
  "event": {
    "pubkey": "<64-hex pubkey matching a saved bunker connection>",
    "kind": 30023,
    "tags": [
      ["d", "my-post"],
      ["title", "My Post"],
      ["summary", "Short summary"],
      ["image", "https://example.com/cover.jpg"],
      ["published_at", "1710000000"],
      ["t", "appweaver"]
    ],
    "content": "",
    "id": "<filled by blog:publish>",
    "sig": "<filled by blog:publish>"
  }
}
```

The `relays` field stays outside the signed event. `blog:publish` copies the
Markdown into `event.content`, bumps `created_at` when signing is needed, signs
with the saved bunker connection whose user pubkey matches `event.pubkey`, and
publishes to every wrapper relay.

## Publish and build

From `apps/landing`:

```sh
bun run blog:publish my-post
bun run blog:sync my-post
bun run blog:build
```

Use the wrapper filename without `.json` as the slug; it must match the event's
`d` tag. `publish` sends only that post to Nostr. `sync` publishes the selected
post, then builds the entire blog locally. `build` builds locally without
contacting relays. Use `--all` instead of a slug with `publish` or `sync` to
publish every post explicitly.

Publishing shows when it is waiting for the bunker and reports each relay's
result as it arrives. Each relay gets up to 10 seconds to connect and acknowledge
the event. At least one relay must accept the post. Rerunning the same command
reuses the saved signature if the post has not changed.

Per-post images can be stored in `apps/landing/blog/<slug>/` and referenced in
Markdown with `https://getappweaver.com/blog/<slug>/<image>.png`. `blog:build`
copies that directory to `public/blog/<slug>/` so the deployed website and the
NIP-23 long-form Nostr event use the same image URLs.
