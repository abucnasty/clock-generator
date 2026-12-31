import { CONTAINER_TABS } from '../containers/containerTabs';
import { DRILL_TABS } from '../drills/drillTabs';
import type { EditorPart } from '../editorPart';

/** The settings of chests, vehicles, rocket silos and mining drills: tabs */
export const container_settings: EditorPart = { tabs: [...CONTAINER_TABS, ...DRILL_TABS] };
