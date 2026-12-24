// What a Mac's web view (WebKit, as in Safari) does differently from the others, made up for by the page. Each page calls macPage() once.
//
// A click gives no focus there to a button, a checkbox, a radio or a link: Safari keeps the keyboard where it was, as Mac apps do. Chromium, and
// WebKit on Linux, focus what is clicked, and Tilth is written for that: a menu gives focus back to the button that opened it, a card to where it
// was opened from, the composer's list closes when focus leaves the form, and a press of Tab goes on from what was clicked. Without it, a click
// would instead drop focus to the page or to the card around the button.
// WebKit makes one exception, which is the cure: a control with a tabindex attribute is focused by a click like anything else that has one. So every
// control that has none is given tabindex="0", which changes neither the tab order nor anything in another engine. (Tab itself already reaches every
// control: the web view Tilth runs in is set up for that.)

import { macWebKit } from "./webkit-rules.ts";

/** What a click does not focus in a Mac's WebKit. Text fields and lists are focused there as everywhere; they are matched too and lose nothing by it. */
const CONTROLS = "button, input, select, summary, a[href]";

function tag(el: Element): void {
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0");
}

function tagAll(root: Element): void {
  if (root.matches(CONTROLS)) tag(root);
  for (const el of root.querySelectorAll(CONTROLS)) tag(el);
}

/**
 * Gives every control a tabindex, now and as the page changes. A control whose tabindex is taken away again (a row that was the one stop of its
 * list and is no longer) gets it back.
 */
export function focusOnClick(doc: Document = document): void {
  tagAll(doc.documentElement);
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "attributes") {
        if (r.target instanceof Element && r.target.matches(CONTROLS)) tag(r.target);
      } else for (const node of r.addedNodes) if (node instanceof Element) tagAll(node);
    }
  }).observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["tabindex"] });
}

/**
 * Sets a page up for a Mac's web view, and does nothing anywhere else. `?webkit` in the address turns it on in any browser, so its harmlessness can
 * be seen where there is no Mac.
 */
export function macPage(): void {
  if (!macWebKit(navigator.userAgent) && !new URLSearchParams(location.search).has("webkit")) return;
  document.documentElement.dataset.webkit = "mac";
  focusOnClick();
}
