/** A machine, inserter, belt, chest or drill of a unit: what it is by itself, what it is joined to, and where it stands */
export interface UnitPart {
    key: string;
    what: string;
    /** The parts it names, by what they are to it ("source", "sink", "target") */
    joins: readonly (readonly [role: string, key: string])[];
    at?: { x: number; y: number };
}

/**
 * The parts of a unit in an order that follows from what each is and how they are joined, whatever order they are listed in:
 * two units with the same parts joined the same way come out in the same order. Parts that nothing tells apart, such as two
 * equal inserters between the same two machines, go by their place (x, then y), and by the list where they have none.
 * It only proposes which parts correspond: the caller compares the units in this order.
 *
 * `names` numbers the descriptions met so far. Give every unit of a build the same map.
 */
export function orderOfParts(parts: readonly UnitPart[], names: Map<string, number>): string[] {
    const numberOf = (text: string): number => {
        const known = names.get(text) ?? names.size;
        names.set(text, known);
        return known;
    };
    const joined = new Map<string, (readonly [string, string])[]>(parts.map(part => [part.key, []]));
    for (const { key, joins } of parts) for (const [role, other] of joins) {
        joined.get(key)!.push([`to ${role}`, other]);
        joined.get(other)!.push([`from ${role}`, key]);
    }
    let numbers = new Map(parts.map(part => [part.key, numberOf(part.what)]));
    const settle = (): void => {
        for (let kinds = 0; kinds !== new Set(numbers.values()).size;) {
            kinds = new Set(numbers.values()).size;
            numbers = new Map(parts.map(({ key }) => [key,
                numberOf(JSON.stringify([numbers.get(key), joined.get(key)!.map(([role, other]) => `${role} ${numbers.get(other)}`).sort()]))]));
        }
    };
    settle();
    while (new Set(numbers.values()).size < parts.length) {
        const alike = new Map<number, UnitPart[]>();
        for (const part of parts) alike.set(numbers.get(part.key)!, [...(alike.get(numbers.get(part.key)!) ?? []), part]);
        // the parts with a place first: a belt between them then follows from them
        const [number, tied] = [...alike].filter(([, set]) => set.length > 1)
            .sort(([a, one], [b, other]) => Number(one[0].at === undefined) - Number(other[0].at === undefined) || a - b)[0];
        const [first] = [...tied].sort((a, b) => a.at === undefined || b.at === undefined ? 0 : a.at.x - b.at.x || a.at.y - b.at.y);
        numbers.set(first.key, numberOf(`first of ${number}`));
        settle();
    }
    return parts.map(part => part.key).sort((a, b) => numbers.get(a)! - numbers.get(b)!);
}
