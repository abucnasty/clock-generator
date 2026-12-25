import type { JoinLayout } from "../../../../src/entities/belt/join/join-model";
import { STEP } from "../../../../src/entities/belt/join/join-rules";
import { ReferenceInput, Rule, RULE, SplitterReference, Stack } from "./reference";

/** What the replay needs of a reference: SplitterReference, or two of them for two splitters in a row */
export type Reference = Pick<SplitterReference, "tick" | "hasRoom">;

/**
 * Two splitters in a row: one unchanged SplitterReference for each. The second one moves its own lines and every line back
 * to the first one's outputs, as the belt join family orders the movement (downstream first); the first one then moves only
 * its inputs and the lines before them, and hands over onto the outputs that both hold.
 */
class RowReference implements Reference {
    private readonly first: SplitterReference;
    private readonly second: SplitterReference;
    private readonly own: Set<string>;

    constructor({ lines, splitters }: JoinLayout, rule: Rule) {
        const [first, second] = splitters!;
        const own = new Set(Object.values(first.inputs).flat());
        for (let size = 0; size !== own.size;) {
            size = own.size;
            for (const { id, feeds } of lines) if (feeds !== undefined && own.has(feeds)) own.add(id);
        }
        const outputs = Object.values(first.outputs).flat();
        this.own = own;
        this.second = new SplitterReference({ lines: lines.filter(({ id }) => !own.has(id)), splitters: [second] }, rule);
        this.first = new SplitterReference({ splitters: [first],
            lines: lines.filter(({ id }) => own.has(id) || outputs.includes(id)).map(line => (own.has(line.id) ? line : { id: line.id, length: line.length })) }, rule);
        for (const id of outputs) this.first["lines"].set(id, this.second["lines"].get(id)!);
        const move = this.first["move"].bind(this.first);
        this.first["move"] = (line, is_first) => { if (own.has(line.id)) move(line, is_first); };
    }

    tick({ put_ons, ends, extra_step }: ReferenceInput): Stack[] {
        const of = (own: boolean): ReferenceInput => ({ put_ons: put_ons.filter(({ line }) => this.own.has(line) === own), ends: own ? [] : ends });
        this.second.tick(of(false));

        this.first.tick(of(true));
        const all = new Map([...this.second["lines"], ...this.first["lines"]]);
        if (extra_step !== undefined) for (const line of all.values()) for (const stack of line.stacks) if (stack.id === extra_step) stack.position -= STEP;
        return [...all.values()].flatMap(line => line.stacks.map(({ id, position }): Stack => ({ id, position, line: line.id })));
    }

    hasRoom(line: string, position: number): boolean {
        return (this.own.has(line) ? this.first : this.second).hasRoom(line, position);
    }
}

export const referenceOf = (layout: JoinLayout, rule: Rule = RULE): Reference =>
    (layout.splitters!.length === 1 ? new SplitterReference(layout, rule) : new RowReference(layout, rule));
