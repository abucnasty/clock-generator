interface Entry<T> {
    readonly member: T;
    readonly place: number;
    /** An entry nearer to the first of its group, null for the first itself */
    above: Entry<T> | null;
}

/**
 * Members in groups that grow as two of them are joined. Members are told apart as the keys of a Map are. The member added first
 * represents its group.
 */
export class ConnectedComponents<T> {
    private readonly entries = new Map<T, Entry<T>>();

    constructor(members: Iterable<T> = []) {
        for (const member of members) this.firstOf(member);
    }

    has(member: T): boolean {
        return this.entries.has(member);
    }

    /** The member that represents the group of this one. A member not seen before is added, as a group of its own */
    find(member: T): T {
        return this.firstOf(member).member;
    }

    /** Makes one group of the groups of two members, each added when it was not seen before */
    join(a: T, b: T): void {
        const [first_a, first_b] = [this.firstOf(a), this.firstOf(b)];
        if (first_a === first_b) return;
        if (first_a.place < first_b.place) first_b.above = first_a;
        else first_a.above = first_b;
    }

    /** The groups in the order of their first members, each with its members in the order they were added */
    groups(): T[][] {
        const groups = new Map<T, T[]>();
        for (const member of this.entries.keys()) {
            const first = this.find(member);
            if (first === member) groups.set(first, []);
            groups.get(first)!.push(member);
        }
        return [...groups.values()];
    }

    private firstOf(member: T): Entry<T> {
        let entry = this.entries.get(member);
        if (entry === undefined) {
            entry = { member, place: this.entries.size, above: null };
            this.entries.set(member, entry);
        }
        let first = entry;
        while (first.above !== null) first = first.above;
        if (entry !== first) entry.above = first;
        return first;
    }
}
