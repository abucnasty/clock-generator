import type { Editor, EditorKey, EditorPart } from '../editorPart';
import { GROUP_TOOLS } from '../placing/groupTool';
import { takeLike } from '../placing/like';
import { PALETTE } from '../placing/palette';
import { pointerOn } from '../placing/pointerPlace';
import { PointerWatch } from '../placing/PointerWatch';

/** A key that edits: only where the picture is shown, since the Diagram only looks and selects */
const onPicture = (key: string, run: (editor: Editor) => boolean | void): EditorKey => ({ key, run: editor => editor.picture() !== null && run(editor) });

const remove = (editor: Editor) => {
    if (editor.selection.size === 0) return false;
    editor.remove();
};
const takeOrPutAway = (tool: string) => (editor: Editor) => {
    if (editor.entities.length === 0) return false;
    editor.takeTool(editor.tool === tool ? null : tool);
};
/** Takes a copy of the entity under the pointer, else of the selection, in hand. With nothing under the pointer it puts away what is in hand. */
const pick = (editor: Editor) => {
    const picture = editor.picture()!;
    const at = pointerOn(picture);
    const key = at ? picture.itemAt(at)?.key : undefined;
    const under = editor.entities.find(entity => entity.key === key);
    if (under === undefined && editor.tool !== null) return editor.takeTool(null);
    if (under === undefined && editor.selection.size === 0) return false;
    // Copy takes what is selected
    if (under !== undefined) editor.select([under.entity_number]);
    // a belt is drawn on, and what fits onto it is placed
    if (under !== undefined && takeLike(editor, under, PALETTE)) return;
    editor.takeTool('copy');
};

/** Tools that place entities, and move or copy those of the build, with their keys */
export const place_and_move: EditorPart = {
    tools: [...PALETTE, ...GROUP_TOOLS],
    overlays: [{ key: 'pointer-watch', content: PointerWatch }],
    keys: [
        onPicture('r', editor => editor.tool !== null || editor.selection.size > 0 ? editor.turn() : false),
        onPicture('m', takeOrPutAway('move')),
        onPicture('c', takeOrPutAway('copy')),
        onPicture('q', pick),
        onPicture('delete', remove),
        onPicture('backspace', remove),
        // the picture takes it first where it has the focus
        onPicture('escape', editor => editor.tool !== null ? editor.takeTool(null) : false),
    ],
};
