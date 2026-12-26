import { InventoryTransfer } from "../../crafting/sequence/inventory-transfer";
import { OpenRange } from "../../data-types/open-range";
import {
    CircuitNetworkSelection,
    ComparatorString,
    CompareType,
    DeciderCombinatorCondition,
    ControlBehavior,
    ControlBehaviorBuilder,
    DeciderCombinatorConditionBuilder,
    DeciderCombinatorOutputBuilder,
    Direction,
    ClockGeneratorTags,
    Entity,
    EntityType,
    Position,
    SignalId,
    DeciderCombinatorOutput,
    fitPlayerDescription,
} from "../components";


export interface DeciderCombinatorEntity extends Entity {
    readonly name: EntityType;
    readonly position: Position;
    readonly control_behavior: ControlBehavior;
    readonly player_description?: string;
}

class DeciderCombinatorEntityBuilder {
    private position: Position = Position.zero;
    private direction: Direction | undefined = undefined;
    private control_behavior: ControlBehavior = {};
    private player_description: string | undefined = undefined;
    private tags: ClockGeneratorTags | undefined = undefined;

    /** The generator's tags (ClockGeneratorTags), which tools read in place of the description */
    public setTags(tags: ClockGeneratorTags): DeciderCombinatorEntityBuilder {
        this.tags = tags;
        return this;
    }

    public setPosition(position: Position): DeciderCombinatorEntityBuilder {
        this.position = position;
        return this;
    }

    public setDirection(direction: Direction): DeciderCombinatorEntityBuilder {
        this.direction = direction;
        return this;
    }

    public setControlBehavior(control_behavior: ControlBehavior): DeciderCombinatorEntityBuilder {
        this.control_behavior = control_behavior;
        return this;
    }

    public setPlayerDescription(description: string): DeciderCombinatorEntityBuilder {
        this.player_description = fitPlayerDescription(description.split("\n"));
        return this;
    }

    public setMultiLinePlayerDescription(description: string[]): DeciderCombinatorEntityBuilder {
        this.player_description = fitPlayerDescription(description);
        return this;
    }

    public build(): DeciderCombinatorEntity {
        return {
            name: EntityType.DECIDER_COMBINATOR,
            player_description: this.player_description,
            position: this.position,
            ...(this.direction !== undefined ? { direction: this.direction } : {}),
            control_behavior: this.control_behavior,
            ...(this.tags !== undefined ? { tags: { clock_generator: this.tags } } : {}),
        };
    }
}



/**
 * The counter of a clock that counts 1 to `wraparoundValue` on the clock signal, wired from its output back to its
 * input: while the count is below the wraparound value and the lock signal is off, it outputs the count plus 1; at the
 * wraparound value, or with the lock on, it outputs 1 (the else outputs). So the count is never 0, which is what a
 * decider reads with the clock switched off, and with the lock on it waits at 1.
 *
 * The signals in `derived` are counted from 1 as well: a modulo of the count adds a position to the network, and the
 * decider adds the 1 to it, in its outputs and its else outputs alike.
 */
function clock(
    /** The wraparound value: the N in the counter's condition `signal-clock < N`; the counter counts 1 to N, then starts again at 1 */
    wraparound_value: number,
    /** The signal the clock counts on */
    clock_signal_id: SignalId = SignalId.clock,
    /** The signals on the clock's network that count from 1 but are not counted by this combinator, such as modulos of the count */
    derived: SignalId[] = [],
): DeciderCombinatorEntityBuilder {

    const conditions = [
        new DeciderCombinatorConditionBuilder(clock_signal_id)
            .setComparator(ComparatorString.LESS_THAN)
            .setConstant(wraparound_value)
            .build(),
        lockIsOff(CompareType.AND),
    ]

    const starting_at_one = [clock_signal_id, ...derived].map(signal => DeciderCombinatorOutput.constant(signal, 1));

    const outputs = [
        new DeciderCombinatorOutputBuilder(clock_signal_id)
            .setCopyCountFromInput(true)
            .setNetworks(CircuitNetworkSelection.BOTH)
            .build(),
        ...starting_at_one,
    ]

    const control_behavior = new ControlBehaviorBuilder()
        .setDeciderConditions(conditions)
        .setOutputs(outputs)
        .setElseOutputs(starting_at_one)
        .build()

    return new DeciderCombinatorEntityBuilder()
        .setPosition(Position.zero)
        .setControlBehavior(control_behavior)

}

/** The condition that the lock signal is off: absent, as a switched-off constant combinator puts nothing out */
function lockIsOff(compare_type?: CompareType): DeciderCombinatorCondition {
    const condition = new DeciderCombinatorConditionBuilder(SignalId.lock).setComparator(ComparatorString.EQUAL_TO);
    return (compare_type ? condition.setCompareType(compare_type) : condition).build();
}

/**
 * Passes every signal on its input while the lock signal is off, and nothing while it is on: what the combinators
 * wired to its output read is the clock only while the clock runs. It adds 1 to the signals in `starting_at_one`, for
 * a count that the combinators before it left 0-based, such as the subtick clock.
 */
function lockFilter(starting_at_one: SignalId[] = []): DeciderCombinatorEntityBuilder {
    const outputs = [
        new DeciderCombinatorOutputBuilder(SignalId.everything)
            .setCopyCountFromInput(true)
            .build(),
        ...starting_at_one.map(signal => DeciderCombinatorOutput.constant(signal, 1)),
    ]

    const control_behavior = new ControlBehaviorBuilder()
        .setDeciderConditions([lockIsOff()])
        .setOutputs(outputs)
        .setElseOutputs([])
        .build()

    return new DeciderCombinatorEntityBuilder()
        .setPosition(Position.zero)
        .setControlBehavior(control_behavior)
}

function fromRanges(
    input_signal: SignalId,
    input_ranges: OpenRange[],
    signals: SignalId[]
): DeciderCombinatorEntityBuilder {

    const conditions = input_ranges.flatMap(range => DeciderCombinatorCondition.fromOpenRange(range, input_signal));

    const output_signals = signals.map(signal_id => DeciderCombinatorOutput.constant(signal_id, 1));

    const control_behavior = new ControlBehaviorBuilder()
        .setDeciderConditions(conditions)
        .setOutputs(output_signals)
        .build();


    return new DeciderCombinatorEntityBuilder()
        .setPosition(Position.zero)
        .setControlBehavior(control_behavior)
}

/** Never sends its signals: a clock counts from 1, and a signal that is absent reads as 0 */
function never(signals: SignalId[]): DeciderCombinatorEntityBuilder {
    const condition = new DeciderCombinatorConditionBuilder(SignalId.clock).setComparator(ComparatorString.LESS_THAN).setConstant(0).build();
    const control_behavior = new ControlBehaviorBuilder()
        .setDeciderConditions([condition])
        .setOutputs(signals.map(signal_id => DeciderCombinatorOutput.constant(signal_id, 1)))
        .build();
    return new DeciderCombinatorEntityBuilder().setPosition(Position.zero).setControlBehavior(control_behavior);
}

function fromSignalRanges(
    inputs: { signal: SignalId; ranges: OpenRange[] }[],
    output_signals: SignalId[]
): DeciderCombinatorEntityBuilder {
    const conditions = inputs.flatMap(({ signal, ranges }) =>
        ranges.flatMap(range => DeciderCombinatorCondition.fromOpenRange(range, signal)));

    const control_behavior = new ControlBehaviorBuilder()
        .setDeciderConditions(conditions)
        .setOutputs(output_signals.map(signal_id => DeciderCombinatorOutput.constant(signal_id, 1)))
        .build();

    return new DeciderCombinatorEntityBuilder()
        .setPosition(Position.zero)
        .setControlBehavior(control_behavior)
}

function fromInventoryTransfers(
    clock_signal_id: SignalId,
    inventory_transfers: InventoryTransfer[]
): DeciderCombinatorEntityBuilder {
    const input_ranges = inventory_transfers.flatMap(transfer => DeciderCombinatorCondition.fromInserterTransfer(transfer, clock_signal_id));

    const output = new DeciderCombinatorOutputBuilder(SignalId.each)
        .setCopyCountFromInput(false)
        .setConstant(1)
        .setNetworks(CircuitNetworkSelection.RED)
        .build();
    
    const control_behavior = new ControlBehaviorBuilder()
        .setDeciderConditions(input_ranges)
        .setOutputs([output])
        .build();

    return new DeciderCombinatorEntityBuilder()
        .setPosition(Position.zero)
        .setControlBehavior(control_behavior)
}


export const DeciderCombinatorEntity = {
    clock,
    lockFilter,
    never,
    fromRanges,
    fromSignalRanges,
    fromInventoryTransfers,
}