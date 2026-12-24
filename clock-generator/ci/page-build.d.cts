/** Brings the engine's build for the page up to date; gives its folder, and the file in it of each entry of the package */
export function buildForPage(): { folder: string; entries: { name: string; file: string }[] };
