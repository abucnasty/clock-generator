import { useState } from 'react';
import type { EnableControlFormState } from '../components/EnableControlModal';
import type { EnableControlOverride } from '../utils/configForm/formData';
import { enableControlOverrideChanged } from '../utils/enableControlDraft';
import { sortedJson } from '../utils/inserterDraft';

const keyOf = (value?: EnableControlOverride) => value?.mode === 'AUTO' ? undefined : sortedJson(value);

/** Both editors mount once per UUID. Refresh clean controls, but keep a pending rule and its focus. */
export function useInserterRule(saved?: EnableControlOverride) {
    const [rule, setRule] = useState<EnableControlFormState>({ override: saved, changed: false, problems: [] });
    const [base, setBase] = useState({ saved, revision: 0, kept: false });
    const reset = (next: EnableControlOverride | undefined) => {
        setRule({ override: next, changed: false, problems: [] });
        setBase({ saved: next, revision: base.revision + 1, kept: false });
    };

    // The form compares raw input with its opening value. After a conflicting refresh
    // that comparison is stale, so compare with the latest row until the next reset.
    const dirty = base.kept
        ? rule.problems.length > 0 || enableControlOverrideChanged(rule.override, base.saved)
        : rule.changed;
    if (base.saved !== saved && keyOf(base.saved) !== keyOf(saved)) {
        if (dirty) setBase({ ...base, saved, kept: true });
        else reset(saved);
    }
    return { rule, setRule, dirty, revision: base.revision, reset };
}
