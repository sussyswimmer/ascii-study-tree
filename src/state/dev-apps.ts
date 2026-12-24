// The apps the dev store says are on this computer (store.listApps), as Windows and a Mac would each give them: a name, and the key a rule on apps is
// matched against. Those running come first, each half by name.

import type { App } from "./types.ts";

const WINDOWS: readonly [name: string, key: string][] = [
  ["Discord", "discord"],
  ["Google Chrome", "chrome"],
  ["Spotify", "spotify"],
  ["Anki", "anki"],
  ["Canva", "canva"],
  ["Excel", "excel"],
  ["Firefox", "firefox"],
  ["Microsoft Edge", "msedge"],
  ["Microsoft Teams", "ms-teams"],
  ["Notion", "notion"],
  ["Obsidian", "obsidian"],
  ["OneNote", "onenote"],
  ["PowerPoint", "powerpnt"],
  ["Steam", "steam"],
  ["Telegram", "telegram"],
  ["Visual Studio Code", "code"],
  ["VLC media player", "vlc"],
  ["WhatsApp", "whatsapp"],
  ["Word", "winword"],
  ["Zoom Workplace", "zoom"],
  ["Zotero", "zotero"],
];

const MAC: readonly string[] = [
  "Discord",
  "Finder",
  "Google Chrome",
  "Spotify",
  "Anki",
  "App Store",
  "Books",
  "Calculator",
  "Calendar",
  "Dictionary",
  "FaceTime",
  "GoodNotes",
  "Mail",
  "Messages",
  "Microsoft Excel",
  "Microsoft Word",
  "Music",
  "Notes",
  "Notion",
  "Pages",
  "Photos",
  "Preview",
  "Safari",
  "Steam",
  "Terminal",
  "Visual Studio Code",
  "WhatsApp",
  "zoom.us",
];

export function devApps(mac: boolean): App[] {
  return mac ? MAC.map((name) => ({ name, key: name.toLowerCase() })) : WINDOWS.map(([name, key]) => ({ name, key }));
}
