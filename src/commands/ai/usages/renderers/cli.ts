import { C } from '@src/logger';
import type { TextRenderContext } from '@src/system/render-context';

import type { AiUsagesRepresentation } from '../representation';

export function renderAiUsagesCli(
  representation: AiUsagesRepresentation,
  _context: TextRenderContext,
): string {
  const d = representation.data;

  if (d.view === 'unavailable') {
    const lines = [
      `Backend: ${d.backend}`,
      `Source:  ${d.modelSourceTitle}`,
      `Model:   ${d.modelId ?? '(none)'}`,
      '',
      `${C.yellow}${d.reason}${C.reset}`,
    ];

    if (d.hint) {
      lines.push(`${C.gray}${d.hint}${C.reset}`);
    }

    return lines.join('\n');
  }

  const lines = [
    `Backend: ${d.backend}`,
    `Model:   ${d.modelId}`,
    ...(d.planType ? [`Plan:    ${d.planType}`] : []),
    `Status:  ${d.limitReached ? 'Limit reached' : d.allowed ? 'Allowed' : 'Restricted'}`,
  ];

  if (d.credits && (d.credits.unlimited || d.credits.hasCredits)) {
    lines.push(
      `Credits: ${d.credits.unlimited ? 'Unlimited' : (d.credits.balance ?? 'Available')}`,
    );
  }

  if (d.windows.length === 0) {
    lines.push('', 'No rate-limit windows reported.');
  } else {
    lines.push('');

    for (const w of d.windows) {
      const used = Math.max(0, Math.min(100, Math.round(w.usedPercent)));
      const left = Math.max(0, 100 - used);
      const resetAt = new Date(w.resetAtEpochSeconds * 1000).toLocaleString();

      lines.push(
        `${w.label}: ${used}% used (${left}% left) — resets ${resetAt}`,
      );
    }
  }

  return lines.join('\n');
}
