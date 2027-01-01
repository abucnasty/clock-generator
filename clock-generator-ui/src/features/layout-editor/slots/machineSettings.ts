import type { EditorPart } from '../editorPart';
import { MACHINE_TABS } from '../machines/machineTabs';

/** The settings of a machine: General, Inputs, Outputs and Effects tabs. */
export const machine_settings: EditorPart = { tabs: MACHINE_TABS, marks: [] };
