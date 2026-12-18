import { QualityIdType, SignalIdType } from "./constant";
import assert from "../../../common/assert";
import type { ItemRef } from "../../../data/item-ref";

export interface SignalId {
    name: string,
    type: SignalIdType,
    quality?: QualityIdType
}

class SignalIdBuilder {

    private name?: string;
    private type?: SignalIdType;
    private quality?: QualityIdType;

    constructor() { }

    public setName(name: string): SignalIdBuilder {
        this.name = name;
        return this;
    }

    public setType(type: SignalIdType): SignalIdBuilder {
        this.type = type;
        return this;
    }

    public setQuality(quality: QualityIdType): SignalIdBuilder {
        this.quality = quality;
        return this;
    }

    public build(): SignalId {
        assert(this.name, "SignalId name is required");
        assert(this.type, "SignalId type is required");
        return {
            name: this.name!,
            type: this.type!,
            quality: this.quality,
        };
    }
}

function virtual(name: string): SignalId {
    return new SignalIdBuilder()
        .setName(name)
        .setType(SignalIdType.VIRTUAL)
        .build();
}

const clock = new SignalIdBuilder()
    .setName("signal-clock")
    .setType(SignalIdType.VIRTUAL)
    .build()

function item(item: ItemRef): SignalId {
    const signal = new SignalIdBuilder().setName(item.name).setType(SignalIdType.ITEM);
    if (item.quality !== "normal") signal.setQuality(item.quality);
    return signal.build();
}

function toDescriptionString(signal_id: SignalId): string {
    // rich text names virtual signals "virtual-signal", unlike the signal id type "virtual"
    const tag = signal_id.type === SignalIdType.VIRTUAL ? "virtual-signal" : signal_id.type;
    const entries = [
        `${tag}=${signal_id.name}`
    ]
    if (signal_id.quality) {
        entries.push(`quality=${signal_id.quality}`);
    }
    return `[${entries.join(",")}]`;
}


export const SignalId = {
    toDescriptionString,
    item,
    virtual,
    clock,
    each: virtual("signal-each"),
    /** On a constant combinator, it stops every clock while it is on */
    lock: virtual("signal-lock"),
    /** An output that passes every signal on the input */
    everything: virtual("signal-everything"),
}
