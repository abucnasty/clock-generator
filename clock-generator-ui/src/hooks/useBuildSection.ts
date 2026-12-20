import { createContext, useContext, useState } from 'react';

interface SectionContext {
    sections: Record<string, boolean>;
    canStore(key: string): boolean;
    onSectionChange(key: string, open: boolean): void;
}
export const BuildSectionsContext = createContext<SectionContext | null>(null);
/** A small controlled seam for existing disclosures far below App. */
export function useBuildSection(key: string, initially_open = false): [boolean, (open: boolean) => void] {
    const owner = useContext(BuildSectionsContext);
    const [local_open, setLocalOpen] = useState(initially_open);
    return owner?.canStore(key) ? [owner.sections[key] ?? initially_open, open => owner.onSectionChange(key, open)] : [local_open, setLocalOpen];
}
