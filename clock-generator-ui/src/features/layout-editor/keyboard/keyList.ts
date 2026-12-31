import type { WideOnlyCommand } from '../narrow';

export interface ShortcutEntry {
    keys: string;
    does: string;
    /** Alternate wording on narrow screens where placing, moving and drawing are withheld. */
    narrow_does?: string;
    where?: string;
    /** Present when this shortcut belongs to a command withheld on narrow screens. */
    command?: WideOnlyCommand;
}

export interface ShortcutGroup {
    title: string;
    entries: readonly ShortcutEntry[];
}

/** All keyboard shortcuts of the Layout view, in the order shown in the help dialog */
export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
    {
        title: 'Moving around and selecting',
        entries: [
            { keys: 'Arrow keys', does: 'Move focus between entities, or move the tile cursor with a tool in hand', where: 'Picture' },
            { keys: 'Shift + Arrow keys', does: 'Add the next entity to the selection, or move the tile cursor 5 tiles', where: 'Picture' },
            { keys: 'Page Down / Page Up', does: 'Step through all entities row by row (Shift adds)', where: 'Picture' },
            { keys: 'Enter / Space', does: 'Select the focused entity (Shift toggles), use the tool, or start and place a belt', narrow_does: 'Select the focused entity (Shift toggles)', where: 'Picture' },
            { keys: 'Ctrl+A / Cmd+A', does: 'Select all entities', where: 'Picture' },
            { keys: 'F', does: 'Focus the selection, or fit the whole build when nothing is selected', where: 'Picture' },
            { keys: 'E', does: 'Move focus to the settings of the selected entity', where: 'Picture' },
        ],
    },
    {
        title: 'Editing and tools',
        entries: [
            { keys: 'Q', does: 'Copy what is under the pointer, else the selection; put away what is in hand', where: 'Layout and List', command: 'pick' },
            { keys: 'R', does: 'Turn what is in hand or the selection clockwise', where: 'Layout and List', command: 'turn' },
            { keys: 'Shift + R', does: 'Turn what is in hand or the selection counter-clockwise', where: 'Layout and List', command: 'turn' },
            { keys: 'M', does: 'Take or put away Move', where: 'Picture', command: 'move' },
            { keys: 'C', does: 'Take or put away Copy', where: 'Picture', command: 'copy' },
            { keys: 'Delete / Backspace', does: 'Remove the selection', where: 'Picture' },
            { keys: 'Escape', does: 'Give up a belt drag or box, put away what is in hand, or clear the selection', narrow_does: 'Give up a box or clear the selection', where: 'Layout and List' },
            { keys: 'Ctrl+Z / Cmd+Z', does: 'Undo the last edit', where: 'Page' },
            { keys: 'Ctrl+Shift+Z / Ctrl+Y', does: 'Redo an undone edit', where: 'Page' },
        ],
    },
    {
        title: 'View and help',
        entries: [
            { keys: '+ / -', does: 'Zoom in / Zoom out', where: 'Picture' },
            { keys: 'Home / 0', does: 'Fit the whole build', where: 'Picture' },
            { keys: 'Tab / Shift+Tab', does: 'Enter and leave the picture', where: 'Page' },
            { keys: '?', does: 'Open this list of keyboard shortcuts (Escape closes)', where: 'Picture' },
        ],
    },
];
