import type { ResearchChoice } from 'clock-generator/browser';
import type { ResearchTemplateId as TemplateId } from 'clock-generator/light';
import type { openProfileStore } from './researchProfiles';

type ProfileEntry = NonNullable<ReturnType<ReturnType<typeof openProfileStore>['find']>>;

/** What the engine is given of a stored profile or a template: its name, the template it came from and its numbers */
export function researchChoiceOf(entry: ProfileEntry): ResearchChoice {
    return { profile: entry.name, template: entry.is_template ? entry.id as TemplateId : entry.template, bonuses: entry.bonuses };
}

export const RESEARCH_LINE = {
    label: 'Research profile',
    notStored: (name: string) => `"${name}" is not one of your profiles.`,
} as const;
