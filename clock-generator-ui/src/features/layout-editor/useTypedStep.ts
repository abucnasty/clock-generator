import { useId, useState } from 'react';

/** One step of Undo for all that is typed until the field is left */
export function useTypedStep(name: string): { joins: string; endStep: () => void } {
    const id = useId();
    const [visit, setVisit] = useState(0);
    return { joins: `${name}:${id}:${visit}`, endStep: () => setVisit(count => count + 1) };
}
