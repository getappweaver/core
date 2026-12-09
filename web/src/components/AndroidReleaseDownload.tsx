import { createResource, onCleanup, Show } from 'solid-js';

const RELEASES = 'https://github.com/getappweaver/core/releases';
const API = 'https://api.github.com/repos/getappweaver/core/releases';
const APK = 'appweaver-android-arm64.apk';

type Release = {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  assets: { name: string; state: string; size: number }[];
};

function parseVersion(value: string) {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value);

  return match?.slice(1).map(Number);
}

function compare(left: number[], right: number[]) {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

export function AndroidReleaseDownload() {
  const abort = new AbortController();
  onCleanup(() => abort.abort());

  const [download] = createResource(async () => {
    const timeout = window.setTimeout(() => abort.abort(), 10_000);
    try {
      const { signal } = abort;
      const health = await fetch('/api/health', { signal, cache: 'no-store' });

      if (!health.ok) {
        return null;
      }

      const { version } = (await health.json()) as { version?: string };
      const local = parseVersion(version ?? '');

      if (!local) {
        return null;
      }

      let latest: { tag: string; version: number[] } | undefined;
      let best: { tag: string; version: number[] } | undefined;
      for (let page = 1; ; page++) {
        const result = await fetch(`${API}?per_page=100&page=${page}`, {
          signal,
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
        });

        if (!result.ok) {
          return null;
        }

        const releases = (await result.json()) as Release[];
        for (const release of releases) {
          const tag = release.tag_name;
          const candidate = tag.startsWith('v') ? parseVersion(tag) : null;

          if (
            !candidate ||
            release.draft ||
            release.prerelease ||
            !release.assets.some(
              (asset) =>
                asset.name === APK &&
                asset.state === 'uploaded' &&
                asset.size > 0,
            )
          ) {
            continue;
          }

          if (!latest || compare(candidate, latest.version) > 0) {
            latest = { tag, version: candidate };
          }

          if (
            compare(candidate, local) <= 0 &&
            (!best || compare(candidate, best.version) > 0)
          ) {
            best = { tag, version: candidate };
          }
        }

        if (releases.length < 100) {
          break;
        }
      }

      const update =
        latest && compare(latest.version, local) > 0 ? latest.tag : null;

      return {
        best: best?.tag,
        exact: best?.tag === `v${local.join('.')}`,
        update,
      };
    } catch {
      return null;
    } finally {
      window.clearTimeout(timeout);
    }
  });

  const url = () => {
    const tag = download()?.best;

    return tag ? `${RELEASES}/tag/${tag}` : RELEASES;
  };

  const [qr] = createResource(
    () => !download.loading && url(),
    async (href) => {
      try {
        const { toDataURL } = await import('qrcode');

        return {
          href,
          image: await toDataURL(href, { width: 160, margin: 4 }),
        };
      } catch {
        return null;
      }
    },
  );

  return (
    <>
      <p>
        <strong>2.</strong> Install the AppWeaver Android Companion App.
      </p>
      <div class="android-release-download">
        <Show when={qr()?.href === url() && qr()?.image}>
          {(src) => (
            <img
              src={src()}
              width="160"
              height="160"
              alt="Scan to open GitHub Releases"
            />
          )}
        </Show>
        <a href={url()} target="_blank" rel="noopener noreferrer">
          {download()?.best
            ? `Download Android APK · ${download()?.best}`
            : 'Browse GitHub Releases'}
        </a>
      </div>
      <Show when={download.loading}>
        <p role="status">Looking for a matching Android release…</p>
      </Show>
      <Show when={download()}>
        {(release) => (
          <>
            <Show when={!release().exact && release().best}>
              <p>
                Closest available: {release().best}. This older build may not be
                compatible.
              </p>
            </Show>
            <Show when={!release().best}>
              <p>No APK was found at or below your AppWeaver version.</p>
            </Show>
            <Show when={release().update}>
              {(tag) => (
                <p>
                  A newer matching pair is available. Update AppWeaver on this
                  computer to{' '}
                  <a
                    href={`${RELEASES}/tag/${tag()}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {tag()}
                  </a>
                  .{' '}
                  <a
                    class="web-button"
                    href={`${RELEASES}/download/${tag()}/${APK}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Download newer APK · {tag()}
                  </a>
                </p>
              )}
            </Show>
          </>
        )}
      </Show>
      <Show when={!download.loading && download() === null}>
        <p>Could not check for a matching Android APK.</p>
      </Show>
    </>
  );
}
