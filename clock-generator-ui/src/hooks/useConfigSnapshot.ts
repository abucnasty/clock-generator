import { useState } from 'react';
import type { Config } from 'clock-generator/browser';
import { configKeyOf } from '../utils/resultsStaleness';

interface ConfigSnapshot { key: string; config: Config }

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
