import type { EditorPart } from '../editorPart';
import { SectionChooser } from '../sections/SectionChooser';
import { SectionMark } from '../sections/SectionMark';
import { sectionsLayerOf } from '../sections/sectionsLayer';

/** Choosing which section of a build is clocked, and dimming the entities left out of it */
export const sections: EditorPart = {
    register_top: [{ key: 'section-chooser', content: SectionChooser }],
    marks: [{ key: 'section', content: SectionMark }],
    layers: [{ key: 'left-out', layerOf: sectionsLayerOf }],
};
