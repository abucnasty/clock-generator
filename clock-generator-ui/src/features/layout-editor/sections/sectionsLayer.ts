import { LAYOUT_GROUND } from '@/utils/layoutColours';
import { tintItem, type PictureLayer } from '@/utils/layoutTools';
import type { Editor } from '../editorPart';
import { sectionIndexOf } from './sectionState';

/** Opacity of the ground tint laid over entities that the chosen section leaves out */
const LEFT_OUT_ALPHA = 0.5;

/** Always-on layer that dims entities left out of the chosen section, below selection outlines and issue marks */
export function sectionsLayerOf(editor: Editor): PictureLayer | null {
    const { facts, entities } = editor;
    if (facts.chosen === null) return null;
    const { left_out_keys } = sectionIndexOf(entities, facts);
    if (left_out_keys.size === 0) return null;
    return {
        key: 'left-out',
        paint(surface) {
            for (const item of surface.inView()) {
                if (left_out_keys.has(item.key)) tintItem(surface, item, LAYOUT_GROUND, LEFT_OUT_ALPHA);
            }
        },
    };
}
