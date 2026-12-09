import type { TextRenderContext } from '@src/system/render-context';
import { assertUnreachable } from '@src/utils';

import { renderAiModelCli } from './model/renderers/cli';
import type { AiModelRepresentation } from './model/representation';
import { renderAiModelsCli } from './models/renderers/cli';
import type { AiModelsRepresentation } from './models/representation';
import { renderAiUsagesCli } from './usages/renderers/cli';
import type { AiUsagesRepresentation } from './usages/representation';

export type AiCliRepresentation =
  AiModelRepresentation | AiModelsRepresentation | AiUsagesRepresentation;

export function renderAiCli(
  representation: AiCliRepresentation,
  context: TextRenderContext,
): string {
  switch (representation.kind) {
    case 'ai.model':
      return renderAiModelCli(representation, context);
    case 'ai.models':
      return renderAiModelsCli(representation, context);
    case 'ai.usages':
      return renderAiUsagesCli(representation, context);
    default:
      return assertUnreachable(representation);
  }
}
