/**
 * Members in groups that grow as two of them are joined. Members are told apart as the keys of a Map are. The member added first
 * represents its group.
 */
export class ConnectedComponents<T> {
    /** Every member with its place in the order they were added */
    private readonly places = new Map<T, number>();
    /** A member of the same group that was added earlier, for each but the first of a group */
    private readonly earlier = new Map<T, T>();

    constructor(members: Iterable<T> = []) {
        for (const member of members) this.find(member);
    }

    has(member: T): boolean {
        return this.places.has(member);
    }

    /** The member that represents the group of this one. A member not seen before is added, as a group of its own */
    find(member: T): T {
        if (!this.places.has(member)) this.places.set(member, this.places.size);
        let first = member;
        while (this.earlier.has(first)) first = this.earlier.get(first)!;
        if (this.earlier.has(member)) this.earlier.set(member, first);
        return first;
    }

    /** Makes one group of the groups of two members, each added when it was not seen before */
    join(a: T, b: T): void {
        const [first_a, first_b] = [this.find(a), this.find(b)];
        const [place_a, place_b] = [this.places.get(first_a)!, this.places.get(first_b)!];
        if (place_a < place_b) this.earlier.set(first_b, first_a);
        if (place_b < place_a) this.earlier.set(first_a, first_b);
    }

    /** The groups in the order of their first members, each with its members in the order they were added */
    groups(): T[][] {
        const groups = new Map<T, T[]>();
        for (const member of this.places.keys()) {
            const first = this.find(member);
            if (!groups.has(first)) groups.set(first, []);
            groups.get(first)!.push(member);
        }
        return [...groups.values()];
    }
}
