import { useEffect, useMemo, useRef } from 'react';
import { useNotify } from '@/hooks/useMessages';
import { takeSectionMeta, type SectionEditMeta } from '../drawing/newsOfEdits';
import { useBuildEditor } from '../editorPart';
import { matchingSectionOf } from './sectionState';

const SECTION_GONE_TEXT = 'The chosen section is gone. The clock is now for the whole build.';
const SECTION_BACK_TEXT = 'The chosen section is back. The clock is only for it.';
const SECTIONS_JOINED_TEXT = 'Sections joined. The clock now includes them.';

/** Always-mounted overlay that notifies when an edit splits, joins, restores, or silently drops the chosen section */
export function SectionNews() {
    const { build, facts } = useBuildEditor();
    const notify = useNotify();
    const matching = useMemo(() => matchingSectionOf(facts), [facts]);
    const pending_edit = useRef<SectionEditMeta | null>(null);
    const prev_status = useRef<{
        had_chosen: boolean;
        was_exact: boolean;
        section_count: number;
        chosen_key: number | null;
        chosen_entities: ReadonlySet<number>;
        section_of_entity: ReadonlyMap<number, number>;
    } | null>(null);

    const last_build = useRef<object | null>(null);

    // Capture per-build edit metadata keyed by the real committed build object; `tryEdit` previews never become `build`
    useEffect(() => {
        if (last_build.current === build) return;
        last_build.current = build;
        const meta = takeSectionMeta(build);
        if (meta !== null) {
            const before = pending_edit.current;
            pending_edit.current = before === null
                ? meta
                : {
                    explicit_loss: before.explicit_loss || meta.explicit_loss,
                    user_change: meta.user_change,
                };
        } else if (facts.read_state === 'reading') {
            // Undo, Redo, reload, or opening a file produces a build with no edit metadata
            pending_edit.current = null;
        }
    }, [build, facts.read_state]);

    useEffect(() => {
        if (facts.read_state !== 'current') return;
        const pending = pending_edit.current;
        pending_edit.current = null;
        const prev = prev_status.current;
        const had_chosen = facts.chosen !== null;
        const is_exact = facts.chosen !== null && matching !== null;
        const is_partial = facts.chosen !== null && matching === null;

        if (prev !== null && pending !== null && !pending.user_change) {
            if (prev.had_chosen && !had_chosen) {
                if (!pending.explicit_loss && facts.product_problem == null) notify({ severity: 'warning', is_news: true, text: SECTION_GONE_TEXT });
            } else if (!prev.had_chosen && had_chosen) {
                notify({ severity: 'info', is_news: true, text: SECTION_BACK_TEXT });
            } else if (prev.was_exact && is_exact && prev.chosen_key !== null) {
                const joined_other = facts.chosen!.entities.some(n => {
                    const old_section = prev.section_of_entity.get(n);
                    return old_section !== undefined && old_section !== prev.chosen_key;
                });
                if (joined_other) notify({ severity: 'info', is_news: true, text: SECTIONS_JOINED_TEXT });
            } else if (prev.was_exact && is_partial && facts.chosen!.entities.some(n => prev.chosen_entities.has(n))) {
                const reason = facts.sections.length < prev.section_count
                    ? 'Sections joined.'
                    : facts.sections.length > prev.section_count
                        ? 'The chosen section split.'
                        : 'The chosen section changed.';
                notify({ severity: 'info', is_news: true, text: `${reason} Choose a section to clock or the whole build.` });
            }
        }

        const section_of_entity = new Map<number, number>();
        for (const section of facts.sections) {
            for (const entity_number of section.entities) section_of_entity.set(entity_number, section.key);
        }
        prev_status.current = {
            had_chosen,
            was_exact: is_exact,
            section_count: facts.sections.length,
            chosen_key: matching?.key ?? null,
            chosen_entities: new Set(facts.chosen?.entities ?? []),
            section_of_entity,
        };
    }, [facts.read_state, facts.chosen, facts.sections, facts.product_problem, matching, notify]);

    return null;
}
