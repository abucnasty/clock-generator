import { useState } from 'react';
import type { EnableControlFormState } from '../components/EnableControlModal';
import type { EnableControlOverride } from '../utils/configForm/formData';
import { enableControlDraftChanged, enableControlDraftOf, enableControlOverrideChanged } from '../utils/enableControlDraft';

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
