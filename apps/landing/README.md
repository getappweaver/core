# Landing app

## Local build

```sh
bun run --cwd apps/landing dev
bun run --cwd apps/landing build
```

The build reads the workspace's local `plugins.json`, generates plugin content
and copies media, builds the blog and documentation into `public/`, runs Vite,
then creates static app pages in `dist/apps/`. Deploy the resulting build with
the existing Vercel CLI workflow. Generators do not publish or deploy anything.

The homepage links to `/android/`, a dedicated static Vite entry at
`android/index.html`. It introduces the Android Companion and links directly to
the signed GitHub APK, with a confirmed release fallback if discovery fails.
The `/install/` page reuses the homepage's platform-specific install commands
and links to the [pairing guide](../android/README.md). Terminal install commands
use `/install.sh` or `/install.ps1`.

On Windows, the installer offers Claude Code and Codex separately. Each opt-in
installs the missing standalone CLI and ACP adapter, using `npm.cmd` and
installing Node.js LTS through `winget` if needed. Set
`APPWEAVER_WITH_CLAUDE_ACP` or `APPWEAVER_WITH_CODEX_ACP` to `1` to opt in or
`0` to skip without prompting. `APPWEAVER_SKIP_DEPS=1` skips both downloads.
See [Windows ACP setup](../../docs/ANTIGRAVITY_ACP_DESIGN.md#claude-code-and-codex-on-windows)
for sign-in and model selection.

## Public support chat

The homepage's **More** section embeds the public support chat above the
roadmap. The **Support** link also opens `/chat/?nip29=relay.getappweaver.com%27ofleablukoy`
in a new tab. That page displays one room from a `<relay-host>'<group-id>`
reference and can be read without signing in. To join and post publicly, use an
existing Nostr signer or an anonymous guest key saved in this browser’s local
storage. Refreshing restores the guest identity without sending a join request.
Replies show a preview of the original message when it’s available in the room.
Right-click, long-press, or use a message’s **⋯** button for quick reactions,
replies, and copy actions.
Use the profile button to connect, join, leave, or log out. Logging out keeps
the guest key available for next time and does not leave the room.
On wider layouts, the Members panel shows the relay roster and marks members who
posted in the last ten minutes as recently active.
The AppWeaver web app opens the same room in a modal from **Account → Support
Chat** or `/support chat`. It uses the signed-in account for public posts;
opening or closing the modal does not change room membership. The command
returns the public room link in the terminal and over Nostr DM.

## Plugin-owned content

Each registered local plugin exports `landingPage` from its root `landing.ts`.
Use the data-only `PluginLandingDefinition` type in `content-types.ts`. The entry
must not import plugin initialization, persistence, or server modules.

Identity comes from `plugins.json` and the plugin package manifest. The manifest
icon and landing media paths are relative to the plugin root. Store screenshots
and GIFs in `landing/assets/`. `scripts/generate-content.ts` validates declarations,
copies assets to `public/plugin-assets/<alias>/<plugin-relative-path>`, and writes
explicit imports into `src/generated/plugin-content.ts`. Generated files are not
hand-maintained. All UI and static app generators consume that same registry.
`assetAliases` preserves established `/screenshots/...` URLs for published posts:
development maps them to the namespaced copy, and static app generation copies
them into the corresponding `dist/` path. Their source files remain plugin-owned.
The generated media and docs directories are recreated on generation, so removed
content cannot survive as stale deployed files.

## Documentation

Core documents live in the workspace `docs/`. Plugin documents live in each
plugin/module's `docs/`; local README/architecture documents are included throughout
owned module trees. Dependency, profile, build, and upstream vendor trees are
excluded; first-party vendor summaries live in plugin-owned docs.
The generator excludes the core blog directory, which has its own pipeline.

Use normal relative Markdown links and images. For example, from
`plugins/todo/docs/usage.md`, link to core with
`[Web renderer](../../../docs/WEB_RENDERER.md)`; from a plugin root README the
equivalent path is `../../docs/WEB_RENDERER.md`.

`scripts/generate-docs.ts` follows linked Markdown files, renders GFM (including
tables, task lists, and fenced code), preserves GitHub-style heading anchors,
rewrites document links to static website routes, and copies referenced local
assets. A missing local link or asset fails the build with its source path.
Source Markdown remains readable locally; generated HTML lives in
`public/docs/` and is copied into the deployed static build.

- `/docs/`: complete documentation index
- `/docs/core/`: core documentation index
- `/docs/core/<folder>/`: core folder documentation index
- `/docs/core/<document>/`: core document
- `/docs/plugins/`: plugins documentation index
- `/docs/plugins/<alias>/`: plugin documentation index
- `/docs/plugins/<alias>/<folder>/`: plugin folder documentation index
- `/docs/plugins/<alias>/<document>/`: plugin document

## Feature showcase media (Story -> EffectCraft Pipeline)

The headless [story media pipeline](scripts/story-media/generate.ts) extracts pure widget
screenshots and bounding box metadata directly from AppWeaver's native
`StoryDefinition<TState>` scenarios at 2x DPR and compiles 60 FPS WebM videos
via `effectcraft-cli`. Source artifacts live in `plugins/<id>/landing/story-media/<storyId>/`
and published media in `plugins/<id>/landing/assets/`. Todo's [pilot plan](../../plugins/todo/docs/FEATURE_MEDIA_PLAN.md)
tracks the champions showcase implementation.

## Landing-owned scripts

Asset generation, static app/docs/blog generation, demo copying, story recording,
and IndexNow tools live in `scripts/` here. The reusable demo build/runtime remains
owned by the main workspace and web app.

See the [blog guide](blog/README.md#publish-and-build) for publishing one post
and building the blog locally.

Implementation progress: [Phase 1 plan](./LOCALITY_PLAN.md).
