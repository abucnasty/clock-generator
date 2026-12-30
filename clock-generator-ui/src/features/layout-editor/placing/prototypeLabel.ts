/** The name of an entity prototype as the game writes it, for a tool, which has no names of the game data (a test holds the palette to them) */
export function prototypeLabel(name: string): string {
    if (name === 'long-handed-inserter') return 'Long-handed inserter';
    return name.charAt(0).toUpperCase() + name.slice(1).replaceAll('-', ' ');
}
