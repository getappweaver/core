import type { JSX } from 'solid-js';
import { supportChatPath } from '@web/src/nip29/support-room';

export function DocsIcon(props?: { class?: string }): JSX.Element {
  return (
    <svg
      class={props?.class ?? 'site-footer-link-icon'}
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1-2.5-2.5Z" />
      <path d="M6 6h10" />
      <path d="M6 10h10" />
    </svg>
  );
}

export function GitHubIcon(props?: { class?: string }): JSX.Element {
  return (
    <svg
      class={props?.class ?? 'site-footer-link-icon'}
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
    </svg>
  );
}

export function NostrGitIcon(props?: { class?: string }): JSX.Element {
  return (
    <svg
      class={props?.class ?? 'site-footer-link-icon'}
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <line x1="6" y1="3" x2="6" y2="15" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M18 9a9 9 0 0 1-9 9" />
    </svg>
  );
}

export function NostrIcon(props?: { class?: string }): JSX.Element {
  return (
    <svg
      class={props?.class ?? 'site-footer-link-icon'}
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="47 43 167 167"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M210.8 199.4c0 3.1-2.5 5.7-5.7 5.7h-68c-3.1 0-5.7-2.5-5.7-5.7v-15.5c.3-19 2.3-37.2 6.5-45.5 2.5-5 6.7-7.7 11.5-9.1 9.1-2.7 24.9-.9 31.7-1.2 0 0 20.4.8 20.4-10.7s-9.1-8.6-9.1-8.6c-10 .3-17.7-.4-22.6-2.4-8.3-3.3-8.6-9.2-8.6-11.2-.4-23.1-34.5-25.9-64.5-20.1-32.8 6.2.4 53.3.4 116.1v8.4c0 3.1-2.6 5.6-5.7 5.6H57.7c-3.1 0-5.7-2.5-5.7-5.7v-144c0-3.1 2.5-5.7 5.7-5.7h31.7c3.1 0 5.7 2.5 5.7 5.7 0 4.7 5.2 7.2 9 4.5 11.4-8.2 26-12.5 42.4-12.5 36.6 0 64.4 21.4 64.4 68.7v83.2ZM150 99.3c0-6.7-5.4-12.1-12.1-12.1s-12.1 5.4-12.1 12.1 5.4 12.1 12.1 12.1S150 106 150 99.3Z" />
    </svg>
  );
}

export function XIcon(props?: { class?: string }): JSX.Element {
  return (
    <svg
      class={props?.class ?? 'site-footer-link-icon'}
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

export function LinkedInIcon(props?: { class?: string }): JSX.Element {
  return (
    <svg
      class={props?.class ?? 'site-footer-link-icon'}
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 34 34"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M34 2.5v29a2.5 2.5 0 0 1-2.5 2.5h-29A2.5 2.5 0 0 1 0 31.5v-29A2.5 2.5 0 0 1 2.5 0h29A2.5 2.5 0 0 1 34 2.5M10 13H5v16h5zm.45-5.5a2.88 2.88 0 0 0-2.86-2.9H7.5a2.9 2.9 0 0 0 0 5.8 2.88 2.88 0 0 0 2.95-2.81zM29 19.28c0-4.81-3.06-6.68-6.1-6.68a5.7 5.7 0 0 0-5.06 2.58h-.14V13H13v16h5v-8.51a3.32 3.32 0 0 1 3-3.58h.19c1.59 0 2.77 1 2.77 3.52V29h5z" />
    </svg>
  );
}

export function SiteFooter(): JSX.Element {
  return (
    <footer class="site-footer">
      <div class="site-footer-brand">AppWeaver</div>
      <nav class="site-footer-links" aria-label="AppWeaver links">
        <a id="support" href={supportChatPath} target="_blank" rel="noopener noreferrer">
          <span>Support</span>
        </a>
        <a href="/docs/">
          <DocsIcon />
          <span>Docs</span>
        </a>
        <a
          href="https://github.com/getappweaver"
          rel="noreferrer"
          target="_blank"
        >
          <GitHubIcon />
          <span>GitHub</span>
        </a>
        <a
          href="https://gitworkshop.dev/getappweaver.com"
          rel="noreferrer"
          target="_blank"
        >
          <NostrGitIcon />
          <span>Nostr Git</span>
        </a>
        <a
          href="https://nosta.me/getappweaver.com"
          rel="noreferrer"
          target="_blank"
        >
          <NostrIcon />
          <span>Nostr</span>
        </a>
        <a
          href="https://x.com/getappweaver"
          rel="noreferrer"
          target="_blank"
          aria-label="X"
        >
          <XIcon />
        </a>
        <a
          href="https://www.linkedin.com/company/getappweaver"
          rel="noreferrer"
          target="_blank"
        >
          <LinkedInIcon />
          <span>LinkedIn</span>
        </a>
      </nav>
    </footer>
  );
}
