import { createContext, useContext } from 'react';

/** A feature can be mounted more than once. Each reader uses the nearest provider. */
export function featureContext<T>(name: string) {
    const context = createContext<T | null>(null);
    function useValue(): T {
        const value = useContext(context);
        if (value === null) throw new Error(`Missing ${name} provider`);
        return value;
    }
    return [context, useValue] as const;
}
