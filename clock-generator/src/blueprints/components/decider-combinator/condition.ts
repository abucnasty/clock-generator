import { InventoryTransfer } from "../../../crafting/sequence/inventory-transfer";
import { OpenRange } from "../../../data-types/open-range";
import { SignalId } from "../signal";
import { ComparatorString, CompareType, CircuitNetworkSelection } from "./constants";

export interface DeciderCombinatorCondition {
    readonly first_signal: SignalId;
    /**
     * Specifies how the inputs should be compared. If not specified, defaults to "<".
     */
    readonly comparator: ComparatorString;
    /**
     * Tells how this condition is compared with the preceding conditions in the corresponding conditions array. Defaults to "or".
     */
    readonly compare_type?: CompareType;
    /**
     * Constant to compare first_signal to. 
     * Has no effect when second_signal is set. 
     * When neither second_signal nor constant are specified, the effect is as though constant were specified with the value 0.
     */
    readonly constant?: number;
    /**
     * What to compare [first_signal] to. If not specified, first_signal will be compared to constant.
     */
    readonly second_signal?: SignalId;
    /**
     * Which circuit networks (red/green) to read first_signal from. Defaults to both.
     */
    readonly first_signal_networks?: CircuitNetworkSelection;
     /**
     * Which circuit networks (red/green) to read second_signal from. Defaults to both.
     */
    readonly second_signal_networks?: CircuitNetworkSelection;
}

export class DeciderCombinatorConditionBuilder {

    private compare_type: CompareType | undefined = undefined;
    private constant: number | undefined = undefined;
    private second_signal: SignalId | undefined = undefined;
    private first_signal_networks: CircuitNetworkSelection | undefined = undefined;
    private second_signal_networks: CircuitNetworkSelection | undefined = undefined;
    private comparator: ComparatorString = ComparatorString.LESS_THAN;

    constructor(
        private readonly first_signal: SignalId,
    ) { }

    public setComparator(comparator: ComparatorString): DeciderCombinatorConditionBuilder {
        this.comparator = comparator;
        return this;
    }

    public setCompareType(compare_type: CompareType): DeciderCombinatorConditionBuilder {
        this.compare_type = compare_type;
        return this;
    }

    public setConstant(constant: number): DeciderCombinatorConditionBuilder {
        this.constant = constant;
        return this;
    }

    public setSecondSignal(second_signal: SignalId): DeciderCombinatorConditionBuilder {
        this.second_signal = second_signal;
        return this;
    }

    public setFirstSignalNetworks(networks: CircuitNetworkSelection): DeciderCombinatorConditionBuilder {
        this.first_signal_networks = networks;
        return this;
    }

    public setSecondSignalNetworks(networks: CircuitNetworkSelection): DeciderCombinatorConditionBuilder {
        this.second_signal_networks = networks;
        return this;
    }

    public build(): DeciderCombinatorCondition {
        return {
            first_signal: this.first_signal,
            comparator: this.comparator,
            compare_type: this.compare_type,
            constant: this.constant,
            second_signal: this.second_signal,
            first_signal_networks: this.first_signal_networks,
            second_signal_networks: this.second_signal_networks,
        };
    }
}

/**
 * The conditions that hold while `signalId` is in the range: at least its start and at most its end, or, for a range
 * of one value, equal to it (one condition where two would say the same).
 */
function fromOpenRange(open_range: OpenRange, signal_id: SignalId): DeciderCombinatorCondition[] {
    if (open_range.start_inclusive === open_range.end_inclusive) {
        return [new DeciderCombinatorConditionBuilder(signal_id)
            .setComparator(ComparatorString.EQUAL_TO)
            .setConstant(open_range.start_inclusive)
            .build()];
    }

    const start = new DeciderCombinatorConditionBuilder(signal_id)
        .setComparator(ComparatorString.GREATER_THAN_OR_EQUAL_TO)
        .setConstant(open_range.start_inclusive)
        .build();

    const end = new DeciderCombinatorConditionBuilder(signal_id)
        .setComparator(ComparatorString.LESS_THAN_OR_EQUAL_TO)
        .setConstant(open_range.end_inclusive)
        .setCompareType(CompareType.AND)
        .build();

    return [start, end]
}

function fromInserterTransfer(
    inventory_transfer: InventoryTransfer,
    clock_signal_id: SignalId
): DeciderCombinatorCondition[] {

    const item_signal_id = SignalId.item(inventory_transfer.item_name);

    const range_conditions = fromOpenRange(inventory_transfer.tick_range, clock_signal_id);

    const item_condition = new DeciderCombinatorConditionBuilder(SignalId.each)
        .setComparator(ComparatorString.EQUAL_TO)
        .setFirstSignalNetworks(CircuitNetworkSelection.RED)
        .setSecondSignal(item_signal_id)
        .setSecondSignalNetworks(CircuitNetworkSelection.RED)
        .setCompareType(CompareType.AND)
        .build();

    return [...range_conditions, item_condition];
}

export const DeciderCombinatorCondition = {
    fromOpenRange,
    fromInserterTransfer,
}