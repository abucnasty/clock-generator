import { useState } from 'react';
import type { EnableControlFormState } from '../components/EnableControlModal';
import type { EnableControlOverride } from '../utils/configForm/formData';
import { enableControlOverrideChanged } from '../utils/enableControlDraft';

/** Both editors mount once per UUID. Refresh clean controls, but keep a pending rule and its focus. */
export function useInserterRule(saved?: EnableControlOverride) {
    const [rule, setRule] = useState<EnableControlFormState>({ override: saved, changed: false, problems: [] });
    const [base, setBase] = useState({ saved, revision: 0, kept: false });
    const reset = () => setBase({ saved, revision: base.revision + 1, kept: false });

    // The form compares raw input with its opening value. After a conflicting refresh
    // that comparison is stale, so compare with the latest row until the next reset.
    const dirty = base.kept
        ? rule.problems.length > 0 || enableControlOverrideChanged(rule.override, base.saved)
        : rule.changed;
    if (JSON.stringify(base.saved) !== JSON.stringify(saved)) {
        if (dirty) setBase({ ...base, saved, kept: true });
        else reset();
    }
    return { rule, setRule, dirty, revision: base.revision, reset };
}
