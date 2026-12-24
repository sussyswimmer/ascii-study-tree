// What counts as being on the link the user locked a session to. Pure, and the one place that says so: the extension's worker keeps the tab by it,
// and Tilth's composer reads what is pasted by it. `npm run check:link` tests it.
//
// - A page counts when it is the link's own page or one below it on the same site. http and https are alike, and so are a site with "www." and without.
// - A link to a site's front page stands for the whole site, since every page is below it.
// - What follows "#" never matters. What follows "?" matters only where it names the page itself (names), as v does on YouTube.
// - Google's files, a form's pages and Notion's pages go by their id: what else is in the address changes while the same one stays open.
// - With "Whole site" any page of the link's site counts, and of the sites under it (help.example.com under example.com).

/** The longest link taken. */
export const LINK_MAX = 4000;

/** The parts after "?" that name a page rather than say how to show it. */
const names = (url) => (/(?:^|\.)youtube(?:-nocookie)?\.com$/.test(url.hostname) ? ["v"] : ["id", "page_id", "docid"]);

/** Google's editors name a document in the path and then what is done with it, which changes while the same document stays open. */
const GOOGLE_FILE = /^(?:docs|drive|sheets|slides)\.google\.com$/;

/** Notion puts a page's title before its id, and the title may be what is being written. */
const NOTION = /(?:^|\.)notion\.(?:so|site|com)$/;

/** An address typed without its scheme: a host, maybe a port, and what follows. "mailto:a@b.com" is not one. */
const BARE = /^([^/:@?#]+)(?::\d+)?(?:[/?#]|$)/;

const host = (url) => url.hostname.replace(/^www\./, "") + (url.port ? `:${url.port}` : "");

/** Reads an address: a URL of the web, or null. */
function web(text) {
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

/** The page's path with no slash at its end, and for a Google file the file alone: no /edit, no /u/1, and any page of a form. */
function path(url) {
  let at = url.pathname.replace(/\/+$/, "");
  if (GOOGLE_FILE.test(url.hostname)) {
    at = at.replace(/\/u\/\d+(?=\/|$)/, "").replace(/^(\/[a-z]+\/d\/(?!e\/)[^/]+)\/.*$/, "$1").replace(/^(\/file\/d\/[^/]+|\/forms\/d\/e\/[^/]+)\/.*$/, "$1");
  } else if (NOTION.test(url.hostname)) {
    at = at.replace(/^.*?([0-9a-f]{32})$/, "/$1");
  }
  return at;
}

/**
 * The link in what was pasted, as a full address, or null when there is none to lock to. "docs.example.com/essay" is taken as https. A sign-in kept in
 * the address is left out, and a short youtu.be link becomes the page it leads to.
 */
export function readLink(text) {
  const typed = String(text).trim();
  if (typed === "" || typed.length > LINK_MAX || /\s/.test(typed)) return null;
  const bare = BARE.exec(typed);
  const url = web(bare ? `${bare[1] === "localhost" ? "http" : "https"}://${typed}` : typed);
  if (!url || !(url.hostname.includes(".") || url.hostname === "localhost") || url.hostname.endsWith(".")) return null;
  url.username = "";
  url.password = "";
  const short = url.hostname === "youtu.be" ? /^\/([\w-]+)$/.exec(url.pathname) : null;
  if (short) return `https://www.youtube.com/watch?v=${short[1]}`;
  return url.href;
}

/** Whether a tab showing `address` is on `link`. */
export function onLink(address, link, whole) {
  const at = web(address);
  const to = web(link);
  if (!at || !to) return false;
  const here = host(at);
  const site = host(to);
  if (whole) return here === site || here.endsWith(`.${site}`);
  if (here !== site) return false;
  const page = path(to);
  const shown = path(at);
  if (shown !== page && !shown.startsWith(`${page}/`)) return false;
  return names(to).every((name) => !to.searchParams.has(name) || at.searchParams.get(name) === to.searchParams.get(name));
}
