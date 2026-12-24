import { nip19, type NostrEvent } from 'nostr-tools';

export function roomQuoteIds(event: NostrEvent): string[] {
  return [
    ...new Set(
      event.tags.flatMap(([name, id]) =>
        name === 'q' && id !== event.id && /^[a-f0-9]{64}$/.test(id)
          ? [id]
          : [],
      ),
    ),
  ].slice(0, 4);
}

export function roomMessageText(
  event: NostrEvent,
  quotes = roomQuoteIds(event),
): string {
  // Some NIP-C7 clients put the same reference on a leading line of content.
  const lines = event.content.split('\n');
  while (
    quotes.length &&
    /^nostr:n(?:ote|event)1\w+$/.test(lines[0]?.trim() ?? '')
  ) {
    try {
      const decoded = nip19.decode(lines[0].trim().slice('nostr:'.length));

      const id =
        decoded.type === 'nevent'
          ? decoded.data.id
          : decoded.type === 'note'
            ? decoded.data
            : null;

      if (id === null || !quotes.includes(id)) {
        break;
      }

      lines.shift();
      while (lines.length && !lines[0].trim()) {
        lines.shift();
      }
    } catch {
      break;
    }
  }

  return lines.join('\n');
}
