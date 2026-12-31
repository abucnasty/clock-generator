import { useEffect, useMemo, useRef } from 'react';
import { useNotify } from '@/hooks/useMessages';
import { useBuildEditor } from '../editorPart';
import { consumeSectionEditFlags, matchingSectionOf } from './sectionState';

const SECTION_GONE_TEXT = 'The chosen section is gone. The clock is now for the whole build.';

/** Always-mounted overlay that notifies when an edit splits, joins, or silently drops the chosen section */
export function SectionNews() {
    const { facts } = useBuildEditor();
    const notify = useNotify();
    const matching = useMemo(() => matchingSectionOf(facts), [facts]);
    const prev_status = useRef<{
        had_chosen: boolean;
        was_exact: boolean;
        section_count: number;
        chosen_entities: ReadonlySet<number>;
    } | null>(null);

    useEffect(() => {
        if (facts.read_state !== 'current') return;
        const flags = consumeSectionEditFlags();
        const prev = prev_status.current;
        const had_chosen = facts.chosen !== null;
        const is_exact = facts.chosen !== null && matching !== null;
        const is_partial = facts.chosen !== null && matching === null;

        if (prev !== null && flags.edited && !flags.user_change) {
            if (prev.had_chosen && !had_chosen) {
                if (!flags.explicit_loss) notify({ severity: 'warning', text: SECTION_GONE_TEXT });
            } else if (prev.was_exact && is_partial && facts.chosen!.entities.some(n => prev.chosen_entities.has(n))) {
                const reason = facts.sections.length < prev.section_count
                    ? 'Sections joined.'
                    : facts.sections.length > prev.section_count
                        ? 'The chosen section split.'
                        : 'The chosen section changed.';
                notify({ severity: 'info', text: `${reason} Choose a section to clock or the whole build.` });
            }
        }

        prev_status.current = {
            had_chosen,
            was_exact: is_exact,
            section_count: facts.sections.length,
            chosen_entities: new Set(facts.chosen?.entities ?? []),
        };
    }, [facts.read_state, facts.chosen, facts.sections.length, matching, notify]);

    return null;
}
