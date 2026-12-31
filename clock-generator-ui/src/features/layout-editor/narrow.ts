import { useMediaQuery, type Theme } from '@mui/material';

/** Breakpoint below which the Layout view stacks and hides placing, moving and belt-drawing commands. */
export const NARROW_BELOW = 'md' as const;

/** Shown where placing, moving and drawing commands are withheld on a narrow screen. */
export const WIDER_SCREEN_MESSAGE = 'To place, move or draw, use a wider screen.';

/** Single list of commands that require a wider screen; toolbar, menus, pointer and keyboard all check it. */
export const WIDE_ONLY_COMMANDS = ['add-entity', 'move', 'copy', 'turn', 'pick', 'reverse-belt'] as const;

export type WideOnlyCommand = (typeof WIDE_ONLY_COMMANDS)[number];

const WIDE_ONLY_SET: ReadonlySet<string> = new Set(WIDE_ONLY_COMMANDS);

/** Minimum touch target height (px) for buttons below `md`. */
const TOUCH_MIN_HEIGHT = 40;

/** The single narrow-screen check for the Layout view (no device or touch detection). */
export function useIsNarrow(): boolean {
    return useMediaQuery((theme: Theme) => theme.breakpoints.down(NARROW_BELOW), { noSsr: true });
}

/** Whether `command` may run at the current viewport width. */
export function canUseCommand(command: WideOnlyCommand, narrow: boolean): boolean {
    return !narrow || !WIDE_ONLY_SET.has(command);
}

/** Maps a tool key (or descriptor) to its command and checks whether it may be taken at the current width. */
export function canUseTool(tool: { key: string; adds?: boolean } | string, narrow: boolean): boolean {
    if (!narrow) return true;
    const key = typeof tool === 'string' ? tool : tool.key;
    const adds = typeof tool !== 'string' && tool.adds === true;
    if (adds || key.startsWith('place:')) return canUseCommand('add-entity', narrow);
    if (key === 'move') return canUseCommand('move', narrow);
    if (key === 'copy') return canUseCommand('copy', narrow);
    return true;
}

/** Button minHeight that enforces touch targets below `md` while keeping `md` and wider unchanged. */
export const touchHeight = (desktop_px?: number) => ({
    xs: TOUCH_MIN_HEIGHT,
    [NARROW_BELOW]: desktop_px ?? 0,
});
