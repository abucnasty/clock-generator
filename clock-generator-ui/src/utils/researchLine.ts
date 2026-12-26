import type { ResearchChoice, ResearchEdit, ResearchOutside } from 'clock-generator/browser';
import { ChestType, entityLabel } from 'clock-generator/light';
import { chestLabel } from './entityLabel';
import { formatNumberText } from './numberText';
import type { openProfileStore } from './researchProfiles';
import type { ResearchTemplateId as TemplateId } from 'clock-generator/light';

type ProfileEntry = NonNullable<ReturnType<ReturnType<typeof openProfileStore>['find']>>;

/** What the engine is given of a stored profile or a template: its name, the template it came from and its numbers */
export function researchChoiceOf(entry: ProfileEntry): ResearchChoice {
    return { profile: entry.name, template: entry.is_template ? entry.id as TemplateId : entry.template, bonuses: entry.bonuses };
}

export const RESEARCH_LINE = {
    label: 'Research profile',
    notRecorded: 'Research numbers not recorded: this build was not made from a blueprint.',
    edited: (count: number) => `${count} ${count === 1 ? 'value' : 'values'} changed by hand:`,
    outside: 'Not from the blueprint:',
    outsideNote: '(a profile does not change them)',
    notStored: (name: string) => `"${name}" is not one of your profiles.`,
    questionTitle: 'Change the research profile',
    question: (count: number, name: string) => `${count} ${count === 1 ? 'value was' : 'values were'} changed by hand. The profile "${name}" gives:`,
    cancel: 'Cancel',
    keepMine: 'Keep mine',
    useProfile: "Use the profile's",
    undo: (name: string) => `Research profile set to "${name}".`,
} as const;

const KINDS = { machine: 'machine', drill: 'drill', 'drill-stop-margin': 'drill', inserter: 'inserter', lane: 'belt', belt: 'belt' } as const;
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** "machine 3", "rocket silo 3" */
const nameOf = (kind: ResearchEdit['kind'] | ResearchOutside['kind'], id: number) =>
    lower(kind === 'silo' ? chestLabel({ id, type: ChestType.ROCKET_SILO }) : entityLabel(KINDS[kind], id));

/** "machine 3 productivity 250 %", "inserter 7 hand 8", "belt 2 lane 1 stack 4" */
export function editText(edit: Pick<ResearchEdit, 'kind' | 'id' | 'lane'>, value: number): string {
    const who = nameOf(edit.kind, edit.id);
    if (edit.kind === 'drill-stop-margin') return `${who} stop margin ${formatNumberText(value)} items`;
    if (edit.kind === 'inserter') return `${who} hand ${formatNumberText(value)}`;
    if (edit.kind === 'lane') return `${who} lane ${edit.lane} stack ${formatNumberText(value)}`;
    return `${who} productivity ${formatNumberText(value)} %`;
}

/** What the user had: "250 %", or a hand or stack with no unit */
export function yoursText(edit: Pick<ResearchEdit, 'kind' | 'actual'>): string {
    const unit = edit.kind === 'drill-stop-margin' ? ' items' : edit.kind === 'inserter' || edit.kind === 'lane' ? '' : ' %';
    return `(yours ${formatNumberText(edit.actual)}${unit})`;
}

/** "machine 10", or an inserter with no number */
export function outsideText(row: ResearchOutside): string {
    return row.id === undefined ? `an ${row.kind} with no number` : nameOf(row.kind, row.id);
}
