const releases = 'https://github.com/getappweaver/core/releases';
const apkName = 'appweaver-android-arm64.apk';

type GitHubRelease = {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  assets: { name: string; state: string; size: number }[];
};

async function updateDownloadLink(link: HTMLAnchorElement): Promise<void> {
  const response = await fetch(
    'https://api.github.com/repos/getappweaver/core/releases?per_page=100',
    { signal: AbortSignal.timeout(4000), credentials: 'omit', referrerPolicy: 'no-referrer' },
  );

  if (!response.ok) return;

  const items: GitHubRelease[] = await response.json();
  const latest = items
    .filter((item) => !item.draft && !item.prerelease && /^v\d+\.\d+\.\d+$/.test(item.tag_name))
    .filter((item) => [apkName, `${apkName}.sha256`].every((name) =>
      item.assets.some((asset) => asset.name === name && asset.state === 'uploaded' && asset.size > 0),
    ))
    .sort((a, b) => b.tag_name.localeCompare(a.tag_name, 'en', { numeric: true }))[0];

  if (latest) link.href = `${releases}/download/${latest.tag_name}/${apkName}`;
}

const link = document.querySelector<HTMLAnchorElement>('#companion-apk-download');

if (link) void updateDownloadLink(link).catch(() => { /* Keep the confirmed release link. */ });
