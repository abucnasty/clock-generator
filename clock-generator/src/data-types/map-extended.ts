import assert from "../common/assert";

export class MapExtended<K, V> extends Map<K, V> {
    
    constructor(entries?: readonly (readonly [K, V])[] | null) {
        super(entries);
    }

    public getOrThrow(key: K): V {
        const value = this.get(key);
        assert(value !== undefined, `No value found for key ${key}`);
        return value;
    }
}
