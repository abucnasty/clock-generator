import type { LayoutBuild } from 'clock-generator/browser';
import { page_local } from '@/hooks/browserStorage';
import { researchChoiceOf } from '@/utils/researchLine';
import { openProfileStore, STARTING_TEMPLATE_ID } from '@/utils/researchProfiles';

/** The research of a build that starts with an empty grid: the profile chosen last, as for a paste */
export function startingResearch(): LayoutBuild['research'] {
    const store = openProfileStore(page_local);
    return researchChoiceOf(store.find(store.startingId()) ?? store.find(STARTING_TEMPLATE_ID)!);
}
