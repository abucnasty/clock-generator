import type { LayoutPasteAnswer } from '@/worker/layoutTypes';
import { countOf } from '@/utils/undoSnapshot';
import { circuitsRemovedText } from '@/utils/blueprintPaste';
import { RESEARCH_LINE } from '@/utils/researchLine';

/** Said when a pasted blueprint takes the open build's place, before `pastedDetails` */
export const PASTED_MESSAGE = 'Blueprint opened.';

type Pasted = Extract<LayoutPasteAnswer, { kind: 'pasted' }>;

const listed = (names: readonly string[]) => new Intl.ListFormat('en', { type: 'conjunction' }).format(names);

/** Where the setpoint of a pasted blueprint comes from, or that the user has to choose it */
function setpointText({ build, read, suggestion }: Pasted): string {
    if (build.setpoint.item === null || suggestion === null) {
        return (read.build.products?.length ?? 0) > 1 ? 'This build has more than one product. Choose what to clock.' : 'It has no setpoint yet.';
    }
    if (suggestion.build_limit !== undefined) return 'The setpoint is the estimated maximum, lowered to the most the build can hold.';
    if (suggestion.belt_limit !== undefined) return 'The setpoint is the estimated maximum, lowered to what the output belt carries.';
    return 'The setpoint is the estimated maximum of its machines, rounded down.';
}

/** Whether the blueprint holds nothing that a build is made of, as with power poles or entities of a mod alone */
export const hasNothingToClock = ({ build }: Pasted): boolean => build.entities.every(({ kind }) => kind === 'other');

/** What is said of a pasted blueprint wherever it opens: what was read, the setpoint, the research, and what was removed */
export function pastedDetails(pasted: Pasted): string {
    // the entities, as the list beside the picture counts them: a row can be missing for one that waits for an answer
    const read = ([['machine', 'machine'], ['drill', 'mining drill'], ['inserter', 'inserter'], ['chest', 'chest']] as const)
        .map(([kind, name]) => ({ name, count: pasted.build.entities.filter(entity => entity.kind === kind).length }))
        .filter(({ count }) => count > 0).map(({ name, count }) => countOf(count, name, `${name}s`));
    const circuits_removed = circuitsRemovedText(pasted.read.build);
    return [
        ...(read.length > 0 ? [`It has ${listed(read)}.`] : []),
        setpointText(pasted),
        `${RESEARCH_LINE.label}: ${pasted.build.research.profile}.`,
        ...(circuits_removed !== null ? [circuits_removed] : []),
    ].join(' ');
}

/**
 * Puts the focus on the picture once the pasted build is there, where the button that was pressed went with the build or
 * the card before it, or is in a dialog that is still fading out (`leaving`). The page does not scroll for it.
 */
export function focusPictureIfLost(leaving: Element | null): void {
    requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active === null || active === document.body || leaving?.contains(active)) {
            document.querySelector<HTMLElement>('[data-route-diagram]')?.focus({ preventScroll: true });
        }
    });
}
