import {
  formatAcpArgsText,
  type AcpProfileView,
} from '@src/backends/acp-profiles';

export type BotAcpNotice = {
  tone: 'info' | 'success' | 'danger';
  text: string;
};

export type BotAcpViewData = {
  profiles: AcpProfileView[];
  notice: BotAcpNotice | null;
};

type RenderBotAcpTextProps = {
  data: BotAcpViewData;
  prefix: string;
};

export function renderBotAcpText({
  data,
  prefix,
}: RenderBotAcpTextProps): string {
  const lines: string[] = [];

  if (data.notice) {
    lines.push(data.notice.text, '');
  }

  lines.push('ACP profiles:');

  if (data.profiles.length === 0) {
    lines.push('  (none)');
  } else {
    for (const profile of data.profiles) {
      const tag =
        profile.source === 'builtin'
          ? ''
          : profile.source === 'custom'
            ? ' [custom]'
            : ' [plugin]';

      const status =
        profile.status === 'ready'
          ? 'ready'
          : profile.status === 'disabled'
            ? 'disabled'
            : 'not found';

      const command = profile.executable
        ? `${profile.executable}${profile.args.length > 0 ? ` ${formatAcpArgsText(profile.args)}` : ''}`
        : (profile.installHint ?? '(not configured)');

      lines.push(
        `  ${profile.enabled && profile.ready ? '[x]' : '[ ]'} ${profile.title} (${profile.alias})${tag} — ${status}`,
      );

      lines.push(`      ${command}`);
    }
  }

  lines.push(
    '',
    `Use ${prefix}bot backend acp <alias> to start a chat, ${prefix}bot acp scan to rescan, or ${prefix}bot acp save --alias <name> --executable <path> [--args "..."].`,
  );

  return lines.join('\n');
}
