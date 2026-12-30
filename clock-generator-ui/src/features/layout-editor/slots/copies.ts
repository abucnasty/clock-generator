import type { EditorPart } from '../editorPart';

/** Copies of the build beside each other: what an edit does to each copy, and a layer that shows them */
export const copies: EditorPart = { layers: [], editStep: edit => edit };
