import { turnEntities } from 'clock-generator/light';
import { turnBeltBack } from '../drawing/beltTool';
import type { Editor, EditorKey, EditorPart } from '../editorPart';
import { KeyboardShortcutsButton } from '../keyboard/KeyboardShortcutsDialog';
import { toggleKeyboardShortcuts } from '../keyboard/shortcutsBus';

/** Whether the keyboard focus is currently inside the picture surface */
const focusInPicture = () => document.activeElement instanceof Element && document.activeElement.closest('[data-route-diagram]') !== null;

/** A key that acts only while focus is in the picture (and not in Diagram, which is read-only) */
const inPicture = (key: string, run: (editor: Editor) => boolean | void, { shift, read_only = false }: { shift?: boolean; read_only?: boolean } = {}): EditorKey => ({
    key,
    ...(shift !== undefined && { shift }),
    run: editor => focusInPicture() && (read_only || editor.picture() !== null) && run(editor),
});

const takeOrPutAway = (tool: string) => (editor: Editor) => {
    if (editor.view === 'diagram' || editor.entities.length === 0) return false;
    editor.takeTool(editor.tool === tool ? null : tool);
};

const remove = (editor: Editor) => {
    if (editor.view === 'diagram' || editor.selection.size === 0) return false;
    editor.remove();
};

const turnBack = (editor: Editor) => {
    if (turnBeltBack()) return true;
    if (editor.view === 'diagram' || editor.picture() === null || editor.tool !== null || editor.selection.size === 0) return false;
    editor.edit(turnEntities([...editor.selection], -1));
    editor.picture()?.say(`${editor.selection.size === 1 ? '1 entity' : `${editor.selection.size} entities`} turned`);
};

const focusOrFit = (editor: Editor) => {
    if (editor.selection.size > 0) editor.focusSelection();
    else editor.showWhole();
};

const focusSettings = (editor: Editor) => {
    if (editor.selected === null) return false;
    // ensure settings are open if the user closed them with Back
    editor.select([...editor.selection]);
    queueMicrotask(() => document.getElementById('layout-settings')?.focus({ preventScroll: true }));
};

/** Keys of the Layout view beyond those of the picture and its tools, and the shortcut help button */
export const keyboard: EditorPart = {
    bar_controls: [{ key: 'keyboard-shortcuts', content: KeyboardShortcutsButton }],
    keys: [
        inPicture('m', takeOrPutAway('move')),
        inPicture('c', takeOrPutAway('copy')),
        inPicture('delete', remove),
        inPicture('backspace', remove),
        inPicture('f', focusOrFit, { read_only: true }),
        inPicture('e', focusSettings, { read_only: true }),
        inPicture('?', () => toggleKeyboardShortcuts(), { shift: true, read_only: true }),
        inPicture('?', () => toggleKeyboardShortcuts(), { shift: false, read_only: true }),
        // preserves page-wide Shift+R for turning a belt in hand; falls back to turning the selection
        { key: 'r', shift: true, run: turnBack },
    ],
};
