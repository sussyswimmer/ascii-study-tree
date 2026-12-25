// Which web view is a Mac's own (P8). Pure, and apart from mac-rules.ts so the overlay's and the widget's pages load nothing else with it.
// npm run check:shell.

/**
 * Whether the page runs in a Mac's own web view (WebKit), from the user agent. There a click gives a button, a checkbox or a radio no focus, as in
 * Safari. Chrome on a Mac is not it, and neither is WebKit on Linux (Tilth's web view there), which focuses what is clicked.
 */
export function macWebKit(userAgent: string): boolean {
  return /\bMacintosh\b/.test(userAgent) && /\bAppleWebKit\b/.test(userAgent) && !/\b(Chrome|Chromium|Edg|OPR)\b/.test(userAgent);
}
