import { useMemo } from 'react';
import { useConfigurationState } from '@/features/configuration';
import { leftOutReasons } from '@/utils/blueprintPaste';
import { useBuildEditor } from './editorPart';
import { buildStateOf } from './model/buildState';
import type { EditorEntity } from './model/entities';
import { entityOfTarget } from './model/showTarget';

/** What the settings of an entity warn of: the problems of the build that are changed there, and why the import left it out */
export function useWarnings(entity: EditorEntity): string[] {
    const { layout, config, validation_issues } = useConfigurationState();
    const { facts: { notes, unsupplied_chests, loader_fed_chests }, entities } = useBuildEditor();
    const { entity_number, key, kind, id } = entity;
    const has_row = entity.row !== null;
    return useMemo(() => {
        const state = layout === null ? null : buildStateOf(layout, config.setpoint, validation_issues.filter(issue => issue.blocks_generation));
        const problems = state?.kind === 'problems' ? state.problems : [];
        const own = problems.filter(({ target }) => target !== null && entityOfTarget(target, entities, validation_issues)?.key === key).map(({ text }) => text);
        const shared_slots = kind === 'chest' && id !== null
            ? validation_issues
                .filter(issue => (issue.advisory?.kind === 'shared-drill-slots' || issue.advisory?.kind === 'shared-item-slots')
                    && issue.advisory.shared.chest_id === id)
                .map(({ text }) => text)
            : [];
        const unsupplied = kind === 'chest' && unsupplied_chests.has(entity_number)
            ? [loader_fed_chests.has(entity_number)
                ? 'A loader fills this chest, which is not modelled as a supply in the clock.'
                : 'This chest needs a supply.']
            : [];
        const warnings = [...own, ...shared_slots, ...unsupplied];
        // the one that waits for a recipe says so already
        if (has_row || warnings.length > 0) return [...new Set(warnings)];
        return leftOutReasons(notes.filter(note => note.entity_number === entity_number));
    }, [layout, config.setpoint, validation_issues, notes, unsupplied_chests, loader_fed_chests, entities, key, entity_number, kind, id, has_row]);
}
