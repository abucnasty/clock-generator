/** The entities of a decoded blueprint as the steps of the import take them */
import type { BlueprintEntityRead } from "../../src/import/blueprint-entities";
import type { BuildEntity } from "../../src/import/build-entity";
import { circuitsOfPaste, toEntity } from "../../src/resolve/to-entity";
import { DATA } from "./layout-builds";

/** `rows`: the prototypes of a test that has its own */
export const byKind = (reads: readonly BlueprintEntityRead[], rows: Readonly<Record<string, { type?: string } | undefined>> = DATA.entity_footprint): BuildEntity[] =>
    reads.map(read => toEntity(read, circuitsOfPaste(read), rows[read.name]?.type));
