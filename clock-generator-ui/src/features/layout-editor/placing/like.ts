import { entityKindOf } from '@/utils/layoutSizes';
import type { Editor } from '../editorPart';
import type { EditorEntity } from '../model/entities';

let like: EditorEntity | null = null;

/** The entity that a tool is taken for, so that it starts as that one stands. Only while the tool starts, and for its own prototype. */
export const likeOf = (name: string): EditorEntity | null => like?.prototype === name ? like : null;

/** Takes the tool that places another piece of a belt like this one. False where Add entity does not have it. */
export function takeLike(editor: Editor, entity: EditorEntity, tools: readonly { key: string }[]): boolean {
    const key = `place:${entity.prototype}`;
    if (!['belt', 'underground', 'splitter', 'loader'].includes(entityKindOf(entity.prototype)) || !tools.some(tool => tool.key === key)) return false;
    like = entity;
    editor.takeTool(key);
    like = null;
    return true;
}
