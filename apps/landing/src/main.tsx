import { For, Show, createSignal, onCleanup, onMount } from 'solid-js';
import { render } from 'solid-js/web';
import { NostrAuthProvider } from '@web/src/contexts/NostrAuthContext';
import { supportRoom } from '@web/src/nip29/support-room';

import { androidCompanionLink } from './android-companion-link';
import { AppWeaverInstallBlock } from './appweaver-install-block';
import { BlogPostsSection } from './blog-posts';
import { scheduleStageHashScroll, scrollStageToHash } from './hash-scroll';
import { officialApps } from './landing-data';
import { OfficialAppGrid } from './official-app-grid';
import {
  PluginRoute,
  isPluginRoute,
  officialAppForSlug,
  pluginNavItemsForPath,
  routeSlugForPath,
} from './plugin-pages';
import { landingFeatures } from './landing-features';
import { LandingRoom } from './landing-room';
import { RoadmapPanel, appWeaverRoadmapTarget } from './roadmap-panel';
import { SiteFooter } from './site-footer';

import './lightbox.css';
import './styles.css';

const logoUrl = '/appweaver-logo-accent.svg';

type NavItem = {
  sectionId: string | null;
  label: string;
  href: string;
};

type OnePageSectionId = 'intro' | 'features' | 'demo' | 'apps' | 'more';

type HeaderProps = {
  activeSection: string | null;
  navItems: NavItem[];
  introActive: boolean;
  brandText?: string;
  onNavSelect: (sectionId: string) => void;
};

type HomePageProps = {
  demoHref: string;
};

const onePageNavItems: NavItem[] = [
  { sectionId: 'intro', label: 'Intro', href: '#intro' },
  { sectionId: 'features', label: 'Features', href: '#features' },
  { sectionId: 'demo', label: 'Demo', href: '#demo' },
  { sectionId: 'apps', label: 'Apps', href: '#apps' },
  { sectionId: 'more', label: 'More', href: '#more' },
];

function Header(props: HeaderProps) {
  return (
    <header class="stage-header">
      <a
        href="/"
        class="stage-brand"
        classList={{ 'stage-brand--intro-active': props.introActive }}
        aria-hidden={props.introActive ? 'true' : undefined}
        tabIndex={props.introActive ? -1 : undefined}
      >
        <img src={logoUrl} alt="AppWeaver" class="stage-brand-logo" />
        <span class="stage-brand-text" aria-hidden="true">
          {props.brandText ?? 'AppWeaver'}
        </span>
      </a>
      <nav class="stage-nav-simple" aria-label="Landing pages">
        <For each={props.navItems}>
          {(item) => (
            <a
              href={item.href}
              class="stage-nav-simple-item"
              classList={{
                'is-active': props.activeSection === item.sectionId,
              }}
              aria-current={
                props.activeSection === item.sectionId ? 'location' : undefined
              }
              onClick={() => {
                if (item.sectionId) {
                  props.onNavSelect(item.sectionId);
                }
              }}
            >
              {item.label}
            </a>
          )}
        </For>
      </nav>
    </header>
  );
}

function HomePage(props: HomePageProps) {
  return (
    <section class="hero-stage">
      <div class="hero-copy">
        <div class="hero-brand" aria-hidden="true">
          <div class="hero-brand-text">AppWeaver</div>
        </div>
        <div class="hero-brand-launch-row">
          <img src={logoUrl} alt="" class="hero-brand-logo" />
          <a class="hero-android-link" href={androidCompanionLink.href}>
            <span class="hero-android-badge">
              <img src={androidCompanionLink.badgeSrc} alt="" width="44" height="44" />
              <span class="hero-android-badge-text">NEW</span>
            </span>
            <span>
              <span class="hero-android-label">
                {androidCompanionLink.label} <span aria-hidden="true">→</span>
              </span>
              <span class="hero-android-tagline">{androidCompanionLink.tagline}</span>
            </span>
          </a>
        </div>
        <h1 class="hero-title">
          An <span class="hero-title-ai">AI</span>-powered{' '}
          <span class="hero-title-app-hub">App Hub</span> on a computer{' '}
          <span class="hero-title-mark hero-title-mark--computer">
            you control
          </span>
          .
        </h1>
        <p class="hero-description">
          Your data stays <span class="hero-description-mark">local-first</span>
          . You choose which{' '}
          <a href="#apps" class="hero-description-link hero-apps-link">
            <span class="hero-apps-icon" aria-hidden="true">
              <span class="hero-apps-icon-frame hero-apps-icon-frame--todo" />
              <span class="hero-apps-icon-frame hero-apps-icon-frame--bm" />
              <span class="hero-apps-icon-frame hero-apps-icon-frame--jobs" />
              <span class="hero-apps-icon-frame hero-apps-icon-frame--file" />
              <span class="hero-apps-icon-frame hero-apps-icon-frame--journal" />
              <span class="hero-apps-icon-frame hero-apps-icon-frame--nostr-radar" />
            </span>
            <span class="hero-apps-text">apps</span>
          </a>{' '}
          belong in your hub.
        </p>
        <p class="hero-description">
          Use them through{' '}
          <a href={props.demoHref} class="hero-description-link">
            responsive app
          </a>
          , prompts, local terminal input, WebSocket API, or your favourite
          Nostr chat app.
        </p>
        <AppWeaverInstallBlock title={null} />
        <a class="hero-install-guide-link" href="/install/">Installation and Android pairing guide →</a>
      </div>
    </section>
  );
}

function FeatureAccordion(props: {
  openFeatureIndex: number;
  setOpenFeatureIndex: (index: number) => void;
}) {
  return (
    <div class="features-accordion" aria-label="AppWeaver feature groups">
      <For each={landingFeatures}>
        {(feature, index) => (
          <div
            class="feature-panel"
            classList={{
              'feature-panel--open': props.openFeatureIndex === index(),
            }}
          >
            <button
              type="button"
              class="feature-panel-summary"
              aria-expanded={props.openFeatureIndex === index()}
              onClick={() => props.setOpenFeatureIndex(index())}
            >
              <span class="feature-panel-mark" aria-hidden="true" />
              <span class="feature-panel-title">{feature.title}</span>
            </button>
            <div class="feature-panel-body">
              <ul class="feature-panel-list">
                <For each={feature.points}>
                  {(point) => <li class="feature-panel-point" innerHTML={point} />}
                </For>
              </ul>
            </div>
          </div>
        )}
      </For>
    </div>
  );
}

function OfficialAppsSection() {
  return (
    <div class="official-apps">
      <h2 class="section-title short-viewport-section-title">Official Apps</h2>
      <div class="section-heading-row">
        <p class="section-summary">
          Each app adds commands, widgets, AI skills, and local data models to
          your AppWeaver workspace.
        </p>
      </div>

      <OfficialAppGrid apps={officialApps} />
    </div>
  );
}

function MoreSection() {
  const [visible, setVisible] = createSignal(false);
  let supportSection: HTMLElement | undefined;

  onMount(() => {
    if (!supportSection || !('IntersectionObserver' in window)) {
      setVisible(true);
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      setVisible(true);
      observer.disconnect();
    });
    observer.observe(supportSection);
    onCleanup(() => observer.disconnect());
  });

  return (
    <div class="more-section-stack">
      <section class="landing-room-embed" ref={supportSection} aria-labelledby="landing-support-title">
        <h2 class="section-title" id="landing-support-title">Support chat</h2>
        <Show when={visible()}>
          <LandingRoom room={supportRoom} />
        </Show>
      </section>
      <RoadmapPanel
        title="Core Roadmap"
        boardKey="core"
        target={appWeaverRoadmapTarget('core')}
      />
      <BlogPostsSection />
      <SiteFooter />
    </div>
  );
}

function OnePage(props: {
  onActiveSectionChange: (sectionId: OnePageSectionId) => void;
  onHeroTitleReachedChange: (reached: boolean) => void;
}) {
  const [openFeatureIndex, setOpenFeatureIndex] = createSignal(0);
  const [demoViewMode, setDemoViewMode] = createSignal<'desktop' | 'mobile'>(
    'desktop',
  );
  const [shouldLoadDemo, setShouldLoadDemo] = createSignal(false);

  onMount(() => {
    const root = document.querySelector('.one-page-stage');

    if (!(root instanceof HTMLElement)) {
      return;
    }

    const sectionIds: OnePageSectionId[] = [
      'intro',
      'features',
      'demo',
      'apps',
      'more',
    ];
    let frameId: number | null = null;
    let demoObserver: IntersectionObserver | null = null;

    const updateActiveSection = () => {
      frameId = null;
      const rootRect = root.getBoundingClientRect();
      const activationY = rootRect.top + rootRect.height * 0.3;
      const heroTitle = root.querySelector('.hero-title');
      let activeSection: OnePageSectionId = 'intro';

      for (const sectionId of sectionIds) {
        const section = document.getElementById(sectionId);

        if (!section) {
          continue;
        }

        if (section.getBoundingClientRect().top <= activationY) {
          activeSection = sectionId;
        }
      }

      props.onActiveSectionChange(activeSection);

      if (
        activeSection === 'demo' ||
        activeSection === 'apps' ||
        activeSection === 'more'
      ) {
        setShouldLoadDemo(true);
      }

      props.onHeroTitleReachedChange(
        heroTitle instanceof HTMLElement &&
          heroTitle.getBoundingClientRect().top <= rootRect.top + 8,
      );
    };

    const scheduleUpdate = () => {
      if (frameId !== null) {
        return;
      }

      frameId = window.requestAnimationFrame(updateActiveSection);
    };

    const handleHashChange = () => {
      if (scrollStageToHash(root)) {
        scheduleUpdate();
        return;
      }

      scheduleUpdate();
    };

    const cancelInitialHashScroll = scheduleStageHashScroll(
      root,
      scheduleUpdate,
    );

    const demoSection = document.getElementById('demo');

    if (window.location.hash === '#demo') {
      setShouldLoadDemo(true);
    }

    if (demoSection && 'IntersectionObserver' in window) {
      demoObserver = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setShouldLoadDemo(true);
            demoObserver?.disconnect();
            demoObserver = null;
          }
        },
        { root, rootMargin: '100% 0px', threshold: 0 },
      );
      demoObserver.observe(demoSection);
    }

    root.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('hashchange', handleHashChange);
    updateActiveSection();

    onCleanup(() => {
      root.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('hashchange', handleHashChange);
      cancelInitialHashScroll();
      demoObserver?.disconnect();

      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
    });
  });

  return (
    <div class="one-page-stage">
      <section id="intro" class="one-page-section one-page-section--intro">
        <HomePage demoHref="#demo" />
      </section>
      <section
        id="features"
        class="one-page-section one-page-section--features"
      >
        <h2 class="section-title short-viewport-section-title">Features</h2>
        <FeatureAccordion
          openFeatureIndex={openFeatureIndex()}
          setOpenFeatureIndex={setOpenFeatureIndex}
        />
      </section>
      <section id="demo" class="one-page-section one-page-section--demo">
        <h2 class="section-title short-viewport-section-title">
          Interactive Demo
        </h2>
        <div
          class="plugin-demo-view-toggle plugin-demo-view-toggle--interactive"
          aria-label="Choose interactive demo viewport"
        >
          <button
            type="button"
            class="plugin-demo-view-button"
            classList={{
              'plugin-demo-view-button--active': demoViewMode() === 'desktop',
            }}
            onClick={() => setDemoViewMode('desktop')}
          >
            Desktop
          </button>
          <button
            type="button"
            class="plugin-demo-view-button"
            classList={{
              'plugin-demo-view-button--active': demoViewMode() === 'mobile',
            }}
            onClick={() => setDemoViewMode('mobile')}
          >
            Mobile
          </button>
        </div>
        <Show
          when={shouldLoadDemo()}
          fallback={
            <div
              class="one-page-demo-frame one-page-demo-frame--placeholder"
              aria-hidden="true"
            />
          }
        >
          <iframe
            title="AppWeaver interactive demo"
            src="/demo/app/index.html"
            loading="lazy"
            class="one-page-demo-frame"
            classList={{
              'one-page-demo-frame--mobile': demoViewMode() === 'mobile',
            }}
          />
        </Show>
      </section>
      <section id="apps" class="one-page-section one-page-section--apps">
        <OfficialAppsSection />
      </section>
      <section id="more" class="one-page-section one-page-section--more">
        <MoreSection />
      </section>
    </div>
  );
}

function App() {
  const pluginRoute = isPluginRoute(window.location.pathname);
  const [onePageActiveSection, setOnePageActiveSection] =
    createSignal<OnePageSectionId>('intro');
  const [heroTitleReached, setHeroTitleReached] = createSignal(false);
  const [pluginPageActiveSection, setPluginPageActiveSection] =
    createSignal<string>('features');

  return (
    <div class="stage-page">
      <div class="stage-background" />
      <div class="stage-shell">
        <Header
          activeSection={
            pluginRoute ? pluginPageActiveSection() : onePageActiveSection()
          }
          introActive={
            !pluginRoute &&
            onePageActiveSection() === 'intro' &&
            !heroTitleReached()
          }
          brandText={
            pluginRoute
              ? officialAppForSlug(
                  routeSlugForPath(window.location.pathname),
                )?.label.toUpperCase()
              : undefined
          }
          navItems={
            pluginRoute
              ? pluginNavItemsForPath(window.location.pathname)
              : onePageNavItems
          }
          onNavSelect={(sectionId) => {
            if (pluginRoute) {
              setPluginPageActiveSection(sectionId);
              return;
            }

            setOnePageActiveSection(sectionId as OnePageSectionId);
          }}
        />

        <main class="page-sections">
          {pluginRoute ? (
            <PluginRoute
              pathname={window.location.pathname}
              onActiveSectionChange={setPluginPageActiveSection}
            />
          ) : (
            <OnePage
              onActiveSectionChange={setOnePageActiveSection}
              onHeroTitleReachedChange={setHeroTitleReached}
            />
          )}
        </main>
      </div>
    </div>
  );
}

const root = document.getElementById('root')!;
root.textContent = '';

render(
  () => (
    <NostrAuthProvider mode="landing">
      <App />
    </NostrAuthProvider>
  ),
  root,
);
