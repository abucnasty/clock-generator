import { useMemo } from 'react';
import { useConfigurationState } from '@/features/configuration';
import { leftOutReasons } from '@/utils/blueprintPaste';
import { useEditor } from './editorPart';
import { buildStateOf } from './model/buildState';
import type { EditorEntity } from './model/entities';
import { entityOfTarget } from './model/showTarget';

/** What the settings of an entity warn of: the problems of the build that are changed there, and why the import left it out */
export function useWarnings(entity: EditorEntity): string[] {
    const { layout, config, validation_issues } = useConfigurationState();
    const { read, entities } = useEditor();
    const { entity_number, key } = entity;
    const has_row = entity.row !== null;
    return useMemo(() => {
        const state = layout === null ? null : buildStateOf(layout, config.setpoint, validation_issues.filter(issue => issue.blocks_generation));
        const problems = state?.kind === 'problems' ? state.problems : [];
        const own = problems.filter(({ target }) => target !== null && entityOfTarget(target, entities, validation_issues)?.key === key).map(({ text }) => text);
        // the one that waits for a recipe says so already
        if (has_row || own.length > 0 || read === null) return [...new Set(own)];
        return leftOutReasons(read.build.notes.filter(note => note.entity_number === entity_number));
    }, [layout, config.setpoint, validation_issues, read, entities, key, entity_number, has_row]);
}
