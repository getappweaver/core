import { supportChatUrl } from '@src/nostr/support-room';

import type { BuiltinHandler } from '../dispatch';
import { renderBuiltinHelpText } from '../help/renderers/text';

export const handleSupportRoot: BuiltinHandler = (ctx) => {
  const subcommand = ctx.args[0]?.toLowerCase() ?? 'chat';

  if (subcommand === 'help') {
    return Promise.resolve(
      renderBuiltinHelpText({
        prefix: ctx.prefix,
        root: 'support',
        topic: ctx.args[1]?.toLowerCase() ?? null,
      }),
    );
  }

  if (subcommand === 'chat' && ctx.args.length <= 1) {
    return Promise.resolve(`Public AppWeaver support chat: ${supportChatUrl}`);
  }

  return Promise.resolve(`Usage: ${ctx.prefix}support chat`);
};
