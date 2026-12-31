/** The edits of a build that is saved as its blueprint and what the user added. The rules are in docs/maintainer/layout-build-format.md. */
import type { EditedOf, EditOf, EditRefusal } from "../../build/edits/types";
import type { BeltAddition, LayoutBuild } from "../schema";

export type Edited = EditedOf<LayoutBuild>;
export type EditOutcome = Edited | EditRefusal;
export type LayoutEdit = EditOf<LayoutBuild>;

/** A change of the additions of a belt: a lane's fields one by one, and `undefined` to remove a field or all of a lane */
export type BeltAdditionPatch = { [Key in keyof BeltAddition]?: BeltAddition[Key] | undefined };
