/**
 * Shown after a reply that hit the provider's output-token limit, so a cut-off
 * answer is never presented as if it were complete.
 */
export const TRUNCATED_REPLY_NOTE =
  "(This answer was cut short because it reached the length limit. Ask me to continue, or ask for a shorter answer.)";

export function markTruncated(text: string): string {
  return `${text}\n\n${TRUNCATED_REPLY_NOTE}`;
}
