import { BeltNews } from '../drawing/BeltNews';
import { withBeltNews } from '../drawing/newsOfEdits';
import { turnBeltBack } from '../drawing/beltTool';
import { LineButtons } from '../drawing/LineButtons';
import type { EditorPart } from '../editorPart';
import { canUseCommand } from '../narrow';

/** Drawing belts, whose tools are entries of Add entity (`placing/palette.ts`), and what is done with a whole belt */
export const belt_tools: EditorPart = {
    picture_buttons: [{ key: 'belt-line', content: LineButtons }],
    overlays: [{ key: 'belt-news', content: BeltNews }],
    keys: [{ key: 'r', shift: true, run: editor => canUseCommand('turn', editor.narrow) && turnBeltBack() }],
    editStep: withBeltNews,
};
