/** The record of every kind. Which entity is of which kind is in kinds.ts. */
import { BEACON } from "../beacon/record";
import { BELT } from "../belt/record";
import { CHEST } from "../chest/record";
import { DRILL } from "../drill/record";
import { FLUID } from "../fluid/record";
import { INSERTER } from "../inserter/record";
import { LOADER } from "../loader/record";
import { MACHINE } from "../machine/record";
import { OTHER } from "../other/record";
import { ROCKET_SILO } from "../rocket-silo/record";
import { SPLITTER } from "../splitter/record";
import { UNDERGROUND_BELT } from "../underground-belt/record";
import { VEHICLE } from "../vehicle/record";
import type { RecordKind, RecordOfKind } from "./kind";
import type { KindName } from "./kinds";

const RECORD_KINDS = {
    belt: BELT, "underground-belt": UNDERGROUND_BELT, splitter: SPLITTER, loader: LOADER, fluid: FLUID, machine: MACHINE, inserter: INSERTER,
    drill: DRILL, beacon: BEACON, chest: CHEST, vehicle: VEHICLE, "rocket-silo": ROCKET_SILO, other: OTHER,
} satisfies Readonly<Record<KindName, RecordKind>>;

/** The record of an entity of any kind */
export type EntityRecord = { [Kind in KindName]: RecordOfKind<(typeof RECORD_KINDS)[Kind]> }[KindName];

export const recordKindOf = (kind: KindName): RecordKind<EntityRecord> => RECORD_KINDS[kind];

export const isKindName = (kind: unknown): kind is KindName => typeof kind === "string" && Object.hasOwn(RECORD_KINDS, kind);
