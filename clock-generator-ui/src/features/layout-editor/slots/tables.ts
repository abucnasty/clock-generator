import type { EditorPart } from '../editorPart';
import { listedOf, type SettingsKind } from '../model/entities';
import { BeltsTable } from '../tables/BeltsTable';
import { ChestsTable } from '../tables/ChestsTable';
import { DrillsTable } from '../tables/DrillsTable';
import { InsertersTable } from '../tables/InsertersTable';
import { MachineComparison } from '../tables/MachineComparison';
import { MachinesTable } from '../tables/MachinesTable';

const MACHINES: readonly SettingsKind[] = ['machine'];

/** The tables of List, and the register's machines to compare */
export const tables: EditorPart = {
    tables: [
        { key: 'machines', label: 'Machines', kinds: MACHINES, content: MachinesTable },
        { key: 'inserters', label: 'Inserters', kinds: ['inserter'], content: InsertersTable },
        { key: 'belts', label: 'Belts', kinds: ['belt'], content: BeltsTable },
        { key: 'chests', label: 'Chests', kinds: ['chest'], content: ChestsTable },
        { key: 'drills', label: 'Drills', kinds: ['drill'], content: DrillsTable },
    ],
    register_filters: [{ key: 'machines', label: 'Machines', order: 10, count: ({ entities }) => listedOf(entities, MACHINES).length, content: MachineComparison }],
};
