import type { EditorPart } from '../editorPart';
import { INSERTER_TABS, MULTI_INSERTER_TABS } from '../inserters/inserterTabs';

/** The settings of one or many inserters: General and Connections tabs */
export const inserter_settings: EditorPart = {
    tabs: INSERTER_TABS,
    multi_tabs: MULTI_INSERTER_TABS,
};
