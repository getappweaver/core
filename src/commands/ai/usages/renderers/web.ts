import type { WebNode, WebNodeRoot, WebTone } from '@src/web/ui-schema';
import { row, stack, textBlock, textNode } from '@src/web/widgets';

import type { AiUsageWindow, AiUsagesRepresentation } from '../representation';

const REFRESH_ACTION = {
  type: 'command' as const,
  command: 'ai',
  subcommand: 'usages',
  arguments: {},
  options: {},
  recordInTimeline: false,
};

function usageTone(usedPercent: number, limitReached: boolean): WebTone {
  if (limitReached || usedPercent >= 90) {
    return 'danger';
  }

  if (usedPercent >= 70) {
    return 'warning';
  }

  return 'success';
}

function safeCssSuffix(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '-');
}

function metaRow(label: string, value: string, tone?: WebTone): WebNode {
  return {
    type: 'element',
    tag: 'row',
    props: { className: 'ai-usage-row', gap: 'md' },
    children: [
      {
        type: 'element',
        tag: 'text',
        props: { className: 'ai-usage-label', tone: 'muted' },
        children: [textNode(label)],
      },
      {
        type: 'element',
        tag: 'text',
        props: { className: 'ai-usage-value', ...(tone ? { tone } : {}) },
        children: [textNode(value)],
      },
    ],
  };
}

function windowCard(window: AiUsageWindow): {
  node: WebNode;
  widthRule: string;
} {
  const clamped = Math.max(0, Math.min(100, Math.round(window.usedPercent)));
  const remaining = Math.max(0, 100 - clamped);
  const tone = usageTone(clamped, window.limitReached);
  const suffix = safeCssSuffix(window.id);

  const widthRule = `.ai-usage-meter-fill--${suffix} { width: ${clamped}%; }`;

  const node: WebNode = {
    type: 'element',
    tag: 'box',
    props: { className: 'ai-usage-window', padding: 'sm' },
    children: [
      stack(
        [
          {
            type: 'element',
            tag: 'row',
            props: { align: 'between', itemAlign: 'baseline', gap: 'sm' },
            children: [
              {
                type: 'element',
                tag: 'text',
                props: { weight: 'semibold' },
                children: [textNode(window.label)],
              },
              {
                type: 'element',
                tag: 'text',
                props: { tone, weight: 'semibold' },
                children: [textNode(`${clamped}% used · ${remaining}% left`)],
              },
            ],
          },
          {
            type: 'element',
            tag: 'box',
            props: { className: 'ai-usage-meter-track' },
            children: [
              {
                type: 'element',
                tag: 'box',
                props: {
                  className: `ai-usage-meter-fill ai-usage-meter-fill--${suffix}`,
                  tone,
                },
              },
            ],
          },
          {
            type: 'element',
            tag: 'row',
            props: { gap: 'xs', className: 'ai-usage-reset-row' },
            children: [
              {
                type: 'element',
                tag: 'text',
                props: { size: 'sm', tone: 'muted' },
                children: [textNode('Resets')],
              },
              {
                type: 'element',
                tag: 'countdown',
                props: {
                  size: 'sm',
                  tone: 'muted',
                  targetTimestamp: window.resetAtEpochSeconds,
                },
              },
              {
                type: 'element',
                tag: 'text',
                props: { size: 'sm', tone: 'muted' },
                children: [textNode('·')],
              },
              {
                type: 'element',
                tag: 'timestamp',
                props: {
                  size: 'sm',
                  tone: 'muted',
                  timestampMs: window.resetAtEpochSeconds * 1000,
                },
              },
            ],
          },
        ],
        'xs',
      ),
    ],
  };

  return { node, widthRule };
}

function refreshButton(): WebNode {
  return {
    type: 'element',
    tag: 'button',
    props: {
      label: 'Refresh',
      tone: 'muted',
      action: REFRESH_ACTION,
    },
  };
}

export function renderAiUsagesWeb(
  representation: AiUsagesRepresentation,
): WebNodeRoot {
  const d = representation.data;

  const baseCss = `
    .ai-usage-row {
      flex-wrap: nowrap;
      padding: 0.3rem 0.45rem;
    }

    .ai-usage-row:nth-child(even) {
      background: rgba(255, 255, 255, 0.05);
    }

    .ai-usage-label {
      flex: 0 0 5.5rem;
      white-space: nowrap;
    }

    .ai-usage-value {
      min-width: 0;
      margin-left: auto;
      text-align: right;
      overflow-wrap: anywhere;
    }

    .ai-usage-window {
      border: 1px solid color-mix(in srgb, var(--color-border, #555) 75%, transparent);
      background: color-mix(in srgb, #000 26%, transparent);
    }

    .ai-usage-meter-track {
      width: 100%;
      height: 0.42rem;
      background: rgba(255, 255, 255, 0.1);
      overflow: hidden;
    }

    .ai-usage-meter-fill {
      height: 100%;
      min-width: 0;
      background: var(--color-success);
    }

    .ai-usage-meter-fill.tone-success {
      background: var(--color-success);
    }

    .ai-usage-meter-fill.tone-warning {
      background: var(--color-warning);
    }

    .ai-usage-meter-fill.tone-danger {
      background: var(--color-danger);
    }

    .ai-usage-reset-row {
      flex-wrap: wrap;
    }
  `.trim();

  if (d.view === 'unavailable') {
    const contextRows = stack(
      [
        metaRow('Backend', d.backend, 'info'),
        metaRow('Source', d.modelSourceTitle),
        metaRow(
          'Model',
          d.modelId ?? '(none)',
          d.modelId ? undefined : 'muted',
        ),
      ],
      'xs',
    );

    const children: WebNode[] = [
      contextRows,
      {
        type: 'element',
        tag: 'box',
        props: { className: 'ai-usage-window', padding: 'sm' },
        children: [
          stack(
            [
              textBlock(d.reason, 'warning'),
              ...(d.hint ? [textBlock(d.hint, 'muted')] : []),
            ],
            'xs',
          ),
        ],
      },
      {
        type: 'element',
        tag: 'row',
        props: { align: 'end' },
        children: [refreshButton()],
      },
    ];

    return {
      kind: 'ui',
      version: 1,
      meta: { command: 'ai', subcommand: 'usages' },
      stylesheets: [{ id: 'ai-usages', cssText: baseCss }],
      tree: stack(children, 'sm'),
    };
  }

  const metaRows: WebNode[] = [
    metaRow('Backend', d.backend, 'info'),
    metaRow('Model', d.modelId),
    ...(d.planType ? [metaRow('Plan', d.planType, 'info')] : []),
    metaRow(
      'Status',
      d.limitReached ? 'Limit reached' : d.allowed ? 'Allowed' : 'Restricted',
      d.limitReached ? 'danger' : d.allowed ? 'success' : 'warning',
    ),
  ];

  if (d.credits && (d.credits.unlimited || d.credits.hasCredits)) {
    const creditLabel = d.credits.unlimited
      ? 'Unlimited'
      : d.credits.balance !== null
        ? d.credits.balance
        : 'Available';

    metaRows.push(
      metaRow(
        'Credits',
        creditLabel,
        d.credits.overageLimitReached ? 'warning' : 'success',
      ),
    );
  }

  const windowCards = d.windows.map(windowCard);

  const windowNodes: WebNode[] =
    windowCards.length > 0
      ? windowCards.map((entry) => entry.node)
      : [
          {
            type: 'element',
            tag: 'box',
            props: { className: 'ai-usage-window', padding: 'sm' },
            children: [
              textBlock('No rate-limit windows reported by provider.', 'muted'),
            ],
          },
        ];

  const footer = row(
    [
      {
        type: 'element',
        tag: 'timestamp',
        props: {
          size: 'sm',
          tone: 'muted',
          label: 'Updated',
          timestampMs: d.fetchedAtMs,
        },
      },
      refreshButton(),
    ],
    'sm',
  );

  if (footer.type === 'element' && footer.props) {
    footer.props.align = 'between';
    footer.props.itemAlign = 'center';
  }

  const widthCss = windowCards.map((entry) => entry.widthRule).join('\n');

  return {
    kind: 'ui',
    version: 1,
    meta: { command: 'ai', subcommand: 'usages' },
    stylesheets: [
      {
        id: 'ai-usages',
        cssText: widthCss ? `${baseCss}\n${widthCss}` : baseCss,
      },
    ],
    tree: stack([stack(metaRows, 'xs'), ...windowNodes, footer], 'sm'),
  };
}
