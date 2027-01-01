import { useState } from 'react';
import { Typography } from '@mui/material';
import type { LayoutBuild } from 'clock-generator/browser';
import { ResearchProfileSelect } from '@/components/ResearchProfileSelect';
import { page_local } from '@/hooks/browserStorage';
import { RESEARCH_LINE, researchChoiceOf } from '@/utils/researchLine';
import { openProfileStore } from '@/utils/researchProfiles';

/** The research profile of a layout build. Its overrides stand beside the research, so another profile asks nothing. */
export function LayoutResearch({ research, onChange }: { research: LayoutBuild['research']; onChange: (research: LayoutBuild['research']) => void }) {
    const [store] = useState(() => openProfileStore(page_local));
    // a profile made or renamed in the profiles dialog since shows here
    store.reload();
    const entries = store.entries();
    const stored = entries.find(entry => entry.name === research.profile);
    return <>
        <ResearchProfileSelect entries={entries} value={stored?.id ?? ''} label="Research" onChange={id => {
            const entry = store.find(id);
            if (!entry) return;
            store.select(id);
            onChange(researchChoiceOf(entry));
        }} />
        {!stored && <Typography variant="caption">{RESEARCH_LINE.notStored(research.profile)}</Typography>}
    </>;
}
