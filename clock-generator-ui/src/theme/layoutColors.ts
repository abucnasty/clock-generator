import { mod } from 'clock-generator/light';
import type { CombinatorLetter } from 'clock-generator/browser';
import { ROLE, SURFACE, TEXT } from './tokens';

/** Fixed colours for the dark drawing surface shared by the canvas, SVG and their keys in either app mode. */
export const DRAWING = {
    ink: '#1a1a1a', text: '#ffffff', rim: '#e4e4e4',
    focus: '#4fc3f7', outline: '#ffa600', warning: '#ff6b5e',
    tag: '#1d1d1d', tagEdge: '#bdbdbd', active: '#ffc400', inactive: '#9e9e9e',
    hand: '#f5c400', base: '#6b6b6b', idleHand: '#dedede',
    idleBadge: '#aeaeae', idleEdge: '#454545', twinLabel: '#f4f4f4',
    rowBox: '#9a9a9a', rowItem: '#c8c8c8', clockKey: '#191919', dot: '#111111',
    label: TEXT.primary, quiet: '#aab6c8', rate: '#93c5fd', edge: '#93a2b5', leader: '#bfcadb',
    fallback: '#bfc9d6', override: '#73bdff', darkInk: '#111820',
    markerInk: '#090d14', note: ROLE.blue.main, caution: ROLE.yellow.main, limit: '#f5a623',
    markerText: 'rgba(220, 224, 232, 0.92)', beaconReach: '#4f9c93',
    endpoint: '#f6dbb0', highlight: '#f2f8fa', route: '#f59e0b',
} as const;

export const PLACEMENT = {
    allowed: '#37b26c', blocked: '#e5534b', unknown: '#b9b9c9', ink: '#14181d',
} as const;

export const ENTITY = {
    plate: SURFACE.panel, edge: '#dfe6f1', number: TEXT.secondary,
    slot: '#090d13', slotEdge: '#586574', quiet: '#141920', quietEdge: '#2c3543',
    overview: { machine: '#cfd8e6', drill: '#bba981', chest: DRAWING.edge, 'not-clocked': '#5c6573', other: '#4a5462' },
    notClocked: { fill: '#262c35', hatch: '#3b4452', edge: '#9aa6b5' },
    pipe: '#3f4a5a', linked: '#1e3339', unlinked: '#1c232c', linkedEdge: '#89a5b6', unlinkedEdge: '#647189',
    arm: '#e0c060', drop: '#ffca24', dropEdge: '#141210', pivot: '#252c31', pivotEdge: '#667482',
    filterEdge: '#f5f8ff', tagEdge: '#cbd7e5', handText: '#b4dfff', handEdge: '#93caff',
} as const;

export const BELT = {
    body: '#353e47', lane: '#444e59', rib: '#303943', texture: '#17202b', housing: '#232b32',
    hood: '#1b2129', shade: '#05090c', arrowEdge: '#192129', ways: '#cad3da', far: '#8290a5',
    unknownItem: '#ffe162', turbo: '#85cf66', express: '#67b3ff', fast: '#ed8068', basic: '#ebbf4b',
} as const;

export const QUALITY_BADGES: Record<string, string> = {
    uncommon: '#4ec95a', rare: '#3b8fe8', epic: '#b04de0', legendary: '#e8a33b',
};

/**
 * By the number of the belt, so that a belt keeps its colour as belts are added. Each reaches 3 to 1 on both squares of
 * the ground (layoutOf.test.ts), and the eight stay apart from each other
 */
const BELT_COLOURS = ['#2a9db3', '#96702a', '#8166b2', '#e8741a', '#316bef', '#4e9a6a', '#c2477a', '#8f8f2a'];
/** The tint of what stands between the regions (index 0), then of each region by its number */
export const REGION_COLOURS = ['#e1e1e1', '#cde1fa', '#fde2be', '#d8f0d0', '#f0d4ec'];

export const beltColour = (id: number): string => BELT_COLOURS[mod(id, BELT_COLOURS.length)];

/** The tint of region `region` from 1, repeating after four; region 0 is what stands between the regions */
export const regionColour = (region: number): string => REGION_COLOURS[region === 0 ? 0 : ((region - 1) % (REGION_COLOURS.length - 1)) + 1];

/**
 * The ground the picture is drawn on, the same in both themes: the dark grey of the diagram's canvas and of the icon slots
 * (`SURFACE.inset`, theme/tokens.ts), under the lighter squares of the shared checker (`TILE_GRID_SHADE`, theme/tileGrid.ts)
 */
export const LAYOUT_GROUND = SURFACE.inset;

/** The fill of a machine, a drill and a chest */
export const BOX_COLOURS = { machine: '#8fbf8f', drill: '#c9b48a', chest: '#b9b9c9' } as const;
/** The grey of a machine that is not clocked, and the lines of its hatch */
export const NOT_CLOCKED_COLOURS = { grey: '#8a8a8a', hatch: '#5c5c5c' } as const;
/** The number badge of an inserter, and of one that is on at the playhead */
export const BADGE_FILL = { off: DRAWING.text, on: '#F0E442' } as const;

/**
 * The two strokes of each mark, the light one on the wider dark one. No single colour reaches 3 to 1 on all that a mark can
 * lie on, from the ground to the region tints and the badges; of these pairs one stroke always does (layoutOf.test.ts)
 */
export const LAYOUT_MARKS = {
    focus: { light: DRAWING.text, dark: '#000000' },
    selection: { light: '#69e0d0', dark: '#000000' },
} as const;

/**
 * The colour of each combinator's tag, in the order of the rule's colour slots (a letter's `colour`): eleven, spread over the
 * hues, each light enough to hold the dark ink of its letter at 4.5 to 1 and to show at 3 to 1 on both squares of the Layout
 * view's ground (layoutOf.test.ts). The twelfth combinator uses the first again, in a round tag.
 */
export const COMBINATOR_COLOURS = [
    '#ff8fb8', '#ffb347', '#fff275', '#9be15d', '#3fd6a5', '#5fd0ff', '#a9b4ff', '#d59cff', '#ff7bf0', '#a08080', '#60f0f0',
] as const;

/** The ink of a letter on its colour, and of the rim round a tag */
export const COMBINATOR_INK = DRAWING.ink;

export const combinatorColour = (letter: CombinatorLetter): string => COMBINATOR_COLOURS[letter.colour % COMBINATOR_COLOURS.length];
