import { recordKind, type RecordOfKind } from "../record/kind";

export const BEACON = recordKind({
    kind: "beacon",
    blueprint: {},
    items: { module_inventory: 1 },
    stated: {},
});
export type BeaconRecord = RecordOfKind<typeof BEACON>;
