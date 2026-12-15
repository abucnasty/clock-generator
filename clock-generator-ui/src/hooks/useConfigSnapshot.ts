import { useState } from 'react';
import type { Config } from 'clock-generator/browser';
import { configKeyOf } from '../utils/resultsStaleness';

interface ConfigSnapshot { key: string; config: Config }

/** Retains the current value while its serialized key is the same. */
export function useKeyedSnapshot<T>(key: string, value: T): T {
    const [snapshot, setSnapshot] = useState({ key, value });
    if (snapshot.key === key) return snapshot.value;
    setSnapshot({ key, value });
    return value;
}

/** A worker request can retain the config used to calculate its key. */
export function useConfigSnapshot(config: Config): ConfigSnapshot;
export function useConfigSnapshot(config: Config | null): ConfigSnapshot | null;
export function useConfigSnapshot(config: Config | null): ConfigSnapshot | null {
    const key = config === null ? null : configKeyOf(config);
    const next = config === null || key === null ? null : { key, config };
    const [snapshot, setSnapshot] = useState(next);
    if ((snapshot?.key ?? null) === key) return snapshot;
    setSnapshot(next);
    return next;
}
