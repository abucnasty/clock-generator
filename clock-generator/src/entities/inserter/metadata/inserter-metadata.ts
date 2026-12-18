import { ItemSet } from "../../../data/item-ref";
import { QualityIdType } from "../../../blueprints/components";
import { inserterSpecFor } from "./inserter-spec";
import { DEFAULT_INSERTER_QUALITY, InserterType } from "./inserter-type";
import { InserterStackSize } from "./stack-size";
import { ItemName } from "../../../data";
import { BeltDropMetadata, InserterAnimationMetadata } from "./animation";
import { InserterAnimationOverrideConfig } from "../../../config";
import { EntityType } from "../../entity-type";


/** The prototype and quality of an inserter, as the config names them; each defaults to the legendary stack inserter's */
export interface InserterKind {
    prototype?: InserterType;
    quality?: QualityIdType;
}

export interface InserterMetadata {
    animation: InserterAnimationMetadata;
    quality: QualityIdType;
    type: InserterType;
    stack_size: InserterStackSize;
    filters: ItemSet
}

function create(
    source: EntityType, 
    sink: EntityType, 
    stack_size: number, 
    filters: ItemName[],
    overrides: InserterAnimationOverrideConfig,
    belt_drop_metadata?: BeltDropMetadata,
    kind: InserterKind = {}
): InserterMetadata {
    
    // assert(Object.values<number>(InserterStackSize).includes(stackSize), `Inserter has an invalid stack size of ${stackSize}`)

    // a config that names no prototype or quality runs the legendary stack inserter, as before
    const quality_id_type: QualityIdType = kind.quality ?? DEFAULT_INSERTER_QUALITY;
    const inserter_type: InserterType = kind.prototype ?? InserterType.STACK_INSERTER;

    const definition = inserterSpecFor(inserter_type, quality_id_type);

    const animation_metadata = InserterAnimationMetadata.create(
        definition,
        source,
        sink,
        overrides,
        belt_drop_metadata
    )

    return {
        animation: animation_metadata,
        quality: quality_id_type,
        type: inserter_type,
        stack_size: stack_size as InserterStackSize,
        filters: new ItemSet(filters)
    }
}


export const InserterMetadata = {
    create
}