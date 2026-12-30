import type { Editor, EditorKey, EditorPart } from '../editorPart';
import { GROUP_TOOLS } from '../placing/groupTool';
import { PALETTE } from '../placing/palette';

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

/** Tools that place entities, and move or copy those of the build, with their keys */
export const place_and_move: EditorPart = {
    tools: [...PALETTE, ...GROUP_TOOLS],
    keys: [
        onPicture('r', editor => editor.tool !== null || editor.selection.size > 0 ? editor.turn() : false),
        onPicture('m', takeOrPutAway('move')),
        onPicture('c', takeOrPutAway('copy')),
        onPicture('delete', remove),
        onPicture('backspace', remove),
        // the picture takes it first where it has the focus
        onPicture('escape', editor => editor.tool !== null ? editor.takeTool(null) : false),
    ],
};
