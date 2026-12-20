import { useState } from 'react';
import type { EnableControlFormState } from '@/components/EnableControlModal';
import { entityLabel } from '@/utils/entityLabel';
import type { EnableControlOverride, InserterFormData } from '@/utils/configForm/formData';
import { enableControlDraftChanged, enableControlDraftOf, enableControlOverrideChanged } from '@/utils/enableControlDraft';

export function ruleCopySources(inserters: readonly InserterFormData[]) {
    return inserters.flatMap(row => {
        const override = row.overrides?.enable_control;
        return override && override.mode !== 'AUTO' ? [{ uuid: row._uuid, label: entityLabel('inserter', row.id), override }] : [];
    });
}

/** Both editors mount once per UUID. Refresh clean controls, but keep a pending rule and its focus. */
export function useInserterRule(saved?: EnableControlOverride) {
    const [rule, setRule] = useState<EnableControlFormState>({ override: saved, changed: false, problems: [] });
    const [base, setBase] = useState({ saved, revision: 0 });
    const reset = (next: EnableControlOverride | undefined) => {
        setRule({ override: next, changed: false, problems: [] });
        setBase({ saved: next, revision: base.revision + 1 });
    };

    // Compare the text with the latest row, even after it diverges from the opening value.
    const dirty = rule.draft ? enableControlDraftChanged(rule.draft, enableControlDraftOf(base.saved)) : rule.changed;
    if (base.saved !== saved && enableControlOverrideChanged(saved, base.saved)) {
        if (dirty) setBase({ ...base, saved });
        else reset(saved);
    }
    return { rule, setRule, dirty, revision: base.revision, reset };
}
