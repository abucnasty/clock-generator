export type SelectorEntityType = 'machine' | 'inserter' | 'drill' | 'belt' | 'chest';

export interface EntitySelection { kind: SelectorEntityType; id: number }
