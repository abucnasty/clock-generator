/**
 * The colours of the site, in one place: the surfaces from the page down to an inset slot, the five colour roles, the
 * text and the controls' lines. The MUI theme (`theme.ts`) is built from these alone, and `tokens.test.ts` lists
 * every pair of them the site may draw and holds it to WCAG 2.2 AA. No MUI here, so the tests read it as it is.
 *
 * The roles: green filled is a confirm or commit, orange is selection and accent, yellow with an icon and words is a
 * warning, red is danger, blue is for info alerts only, grey text is cancel.
 */

/** The dark theme's elevation overlay is off, so each surface is drawn exactly */
export const SURFACE = {
    /** The body behind the cards — black so panels and charts read cleanly */
    page: '#000000',
    /** A card's or dialog's title bar, an accordion's summary */
    titleBar: '#202020',
    /** The app bar and the workflow bar */
    bar: '#0e0e0e',
    /** An entity row inside a card */
    row: '#191919',
    /** A card's body, dialogs, menus, popovers, messages, the footer */
    panel: '#121212',
    /** Item and filter slots, the blueprint text box */
    inset: '#080808',
} as const;

/** What the surfaces become under the pointer */
const SURFACE_HOVER = {
    row: '#2b2b2b',
    panel: '#252525',
} as const;

/** Each role's fill, its hover (`dark`), a lighter shade, and the text on any of the three */
export const ROLE = {
    orange: { main: '#fca300', light: '#ffc14d', dark: '#c77f00', on: '#000000' },
    green: { main: '#47c985', light: '#6ee0a4', dark: '#34a368', on: '#000000' },
    yellow: { main: '#ffd84d', light: '#ffe37a', dark: '#bfa026', on: '#000000' },
    red: { main: '#ff6e6e', light: '#ff8f8f', dark: '#d94c4c', on: '#000000' },
    blue: { main: '#5cb3ff', light: '#85c7ff', dark: '#2c86d9', on: '#000000' },
} as const;

export const TEXT = {
    primary: '#f5f5f5',
    secondary: '#b5b5b5',
    disabled: 'rgba(181, 181, 181, 0.5)',
    /**
     * Words in the danger colour (a field's problem, Discard, the red chips): the lighter red, 4.5:1 or more on every
     * surface and on a hovered grey. `ROLE.red.main` stays for fills, borders and icons
     */
    error: ROLE.red.light,
} as const;

/**
 * How long a help or Terms popover takes to open or close: fixed and short, as a long one (the Terms) would otherwise
 * take most of half a second to go
 */
export const POPOVER_MS = 200;

export const CONTROL = {
    /** Inputs, outlined buttons and chips, slots */
    border: '#747474',
    /** A switch's track while it is off */
    trackOff: '#747474',
    /** The frame of cards, menus and dialogs: decoration (their text says what they are), so not held to 3:1 */
    edge: '#333333',
    /** The keyboard focus ring, drawn outside the control on the surface around it */
    focus: ROLE.orange.main,
    /** The focus ring inside a filled alert, on the role's dark fill, where the orange is too close (1.3 to 2.2:1) */
    focusOnFill: '#000000',
} as const;

/** Labels drawn over item icons and patterns keep a dark backing in both modes. */
export const OVERLAY = {
    label: '#ffffff', backing: '#1a1a1a',
    iconShadow: 'drop-shadow(0 1px 1px #000)',
    stackShadow: 'drop-shadow(0 2px 1px rgba(0,0,0,0.65))',
    badgeShadow: 'inset 0 1px 4px rgba(0,0,0,0.2)',
    slotShadow: 'inset 0 1px 4px rgba(0,0,0,0.25)',
    rangeEdge: '1px solid rgba(0, 0, 0, 0.35)',
} as const;

/** Depth, not colour: no text or edge sits on a shadow, so none is in the pairs of `tokens.test.ts` */
const SHADOW = {
    /** An item or filter slot sunk into its row */
    inset: 'inset 0 1px 3px rgba(0, 0, 0, 0.6)',
} as const;

/** Resolved browser theme, independent of the saved System preference. */
export type ResolvedColorScheme = 'light' | 'dark';

/** Studio surfaces and ink, paired as dark / light. The layout's lit badge and
 * text drawn directly over item patterns keep the same backing in both modes. */
const STUDIO = {
    'panel': [SURFACE.panel, '#ffffff'],
    'rail': [SURFACE.bar, '#fbfaf7'],
    'canvas': [SURFACE.page, '#f6f5f1'],
    'inset': [SURFACE.inset, '#eceae3'],
    'ruler': [SURFACE.panel, '#f4f2ec'],
    'track': ['#060606', '#ffffff'],
    'track-edge': ['#242424', '#bbb7ae'],
    'grid': ['#303030', '#c5c1b9'],
    'stripe': ['#858585', '#766e60'],
    'stripe-alt': ['#1a1a1a', '#f4f2ec'],
    'head': [SURFACE.titleBar, '#d5ebe5'],
    'bar': [SURFACE.row, '#ece9e2'],
    'band': ['#1c1c1c', '#efede7'],
    'group': ['#242424', '#e1e9eb'],
    'badge': ['#282828', '#ddd9cf'],
    'hover': [SURFACE_HOVER.row, '#dedacf'],
    'rule': ['#2d2d2d', '#ccc8be'],
    'edge': [CONTROL.edge, '#bbb7ad'],
    'frame': ['#414141', '#aaa69b'],
    'strong-edge': ['#505050', '#958f81'],
    'control': ['#898989', '#615d54'],
    'value': ['#ffffff', '#1d1d1b'],
    'title': [TEXT.primary, '#24231f'],
    'text': ['#ededed', '#292823'],
    'detail': ['#e1e1e1', '#34332d'],
    'label': ['#d5d5d5', '#403e38'],
    'secondary': [TEXT.secondary, '#46443d'],
    'quiet': ['#a8a8a8', '#514e46'],
    'muted': ['#a0a0a0', '#56534b'],
    'minor': ['#969696', '#615d54'],
    'accent': [ROLE.orange.main, '#854600'],
    'other': ['#6cb6ff', '#005782'],
    'other-text': ['#8ac5ff', '#004c74'],
    'other-value': ['#cfe6ff', '#003e60'],
    'on-accent': [ROLE.orange.on, '#ffffff'],
    'miss': [ROLE.red.main, '#a52326'],
    'danger': [TEXT.error, '#941d22'],
    'holds': ['#5dd895', '#195b30'],
    'success': [ROLE.green.main, '#226231'],
    'warning': [ROLE.yellow.main, '#665500'],
    'active': ['#f0e442', '#625400'],
    'neutral': ['#ababab', '#596574'],
    'thumb': ['#969696', '#635f56'],
    'shadow': ['#000000', '#332d1f'],
    'overlay': ['#ffffff', '#332d1f'],
    'pulse': ['#69e0d0', '#00695e'],
    'blue': ['#339cdc', '#005d9a'],
    'skyBlue': ['#81d7fa', '#007f99'],
    'orange': ['#ffb344', '#a45b00'],
    'yellow': ['#f2e557', '#807100'],
    'green': ['#3ac499', '#007456'],
    'vermillion': ['#f4773a', '#b43e0c'],
    'reddishPurple': ['#ef93c3', '#a0447b'],
    'track-label': [OVERLAY.label, OVERLAY.label],
    'badge-on': ['#f0e442', '#f0e442'],
} as const;

function studioFor(mode: ResolvedColorScheme) {
    const slot = mode === 'light' ? 1 : 0;
    return Object.fromEntries(Object.entries(STUDIO).map(([key, pair]) => [`--studio-${key}`, pair[slot]]));
}

export interface ThemeTokens {
    studio: Record<string, string>;
    surface: Record<keyof typeof SURFACE, string>;
    hover: Record<keyof typeof SURFACE_HOVER, string>;
    role: Record<keyof typeof ROLE, { main: string; light: string; dark: string; on: string }>;
    text: Record<keyof typeof TEXT, string>;
    control: Record<keyof typeof CONTROL, string>;
    shadow: Record<keyof typeof SHADOW, string>;
}

const DARK_TOKENS: ThemeTokens = { studio: studioFor('dark'), surface: SURFACE, hover: SURFACE_HOVER, role: ROLE, text: TEXT, control: CONTROL, shadow: SHADOW };
const LIGHT_TOKENS: ThemeTokens = {
    studio: studioFor('light'),
    surface: { page: '#d8d5ce', titleBar: '#cfcbc2', bar: '#d7d3ca', row: '#e8e5dd', panel: '#ffffff', inset: '#ffffff' },
    hover: { row: '#c9c3b6', panel: '#e4dfd4' },
    // Role text must reach 4.5:1 even on the title bar; error text also sits on hovered rows.
    role: {
        orange: { main: '#854600', light: '#8a4900', dark: '#713b00', on: '#ffffff' },
        green: { main: '#226231', light: '#286f39', dark: '#195226', on: '#ffffff' },
        yellow: { main: '#665500', light: '#756300', dark: '#574900', on: '#ffffff' },
        red: { main: '#a52326', light: '#9e1d22', dark: '#8e181d', on: '#ffffff' },
        blue: { main: '#005c84', light: '#00678f', dark: '#005271', on: '#ffffff' },
    },
    text: { primary: '#24231f', secondary: '#46443d', disabled: '#706e66', error: '#9e1d22' },
    control: { border: '#6c685e', trackOff: '#6c685e', edge: '#9b9588', focus: '#914d00', focusOnFill: '#ffffff' },
    shadow: { inset: 'inset 0 1px 3px rgba(51, 45, 31, 0.22)' },
};

export function tokensFor(mode: ResolvedColorScheme): ThemeTokens {
    return mode === 'light' ? LIGHT_TOKENS : DARK_TOKENS;
}
