import { ConstantCombinatorSection } from "./constant-combinator";
import {
    DeciderCombinatorCondition,
    DeciderCombinatorOutput
} from "./decider-combinator";
import { SignalId } from "./signal";


export interface DeciderConditions {
    readonly conditions?: DeciderCombinatorCondition[],
    readonly outputs?: DeciderCombinatorOutput[],
    /** What the combinator outputs while the conditions do not hold (Factorio 2.1); an empty list outputs nothing */
    readonly else_outputs?: DeciderCombinatorOutput[],
}

export interface ArithmeticConditions {
    readonly first_signal: SignalId,
    readonly second_constant: number,
    readonly operation: "*" | "%",
    readonly output_signal: SignalId,
}

export interface ControlBehavior {
    readonly decider_conditions?: DeciderConditions
    readonly arithmetic_conditions?: ArithmeticConditions
    /** The logistic sections of a constant combinator, nested as a blueprint stores them */
    readonly sections?: { readonly sections: ConstantCombinatorSection[] }
    /** Whether a constant combinator puts its signals out; on unless stated */
    readonly is_on?: boolean
}

export class ControlBehaviorBuilder {
    private decider_conditions?: DeciderCombinatorCondition[] = undefined;
    private sections?: ConstantCombinatorSection[] = undefined;
    private outputs?: DeciderCombinatorOutput[] = undefined;
    private else_outputs?: DeciderCombinatorOutput[] = undefined;
    private is_on?: boolean = undefined;

    public setDeciderConditions(conditions: DeciderCombinatorCondition[]): ControlBehaviorBuilder {
        this.decider_conditions = conditions;
        return this;
    }

    public setOutputs(outputs: DeciderCombinatorOutput[]): ControlBehaviorBuilder {
        this.outputs = outputs;
        return this;
    }

    public setElseOutputs(outputs: DeciderCombinatorOutput[]): ControlBehaviorBuilder {
        this.else_outputs = outputs;
        return this;
    }

    public setIsOn(is_on: boolean): ControlBehaviorBuilder {
        this.is_on = is_on;
        return this;
    }

    public setSections(sections: ConstantCombinatorSection[]): ControlBehaviorBuilder {
        this.sections = sections;
        return this;
    }

    public build(): ControlBehavior {

        // for constant combinators
        if (this.sections) {
            return {
                sections: { sections: this.sections },
                ...(this.is_on !== undefined ? { is_on: this.is_on } : {}),
            }
        }

        if (this.decider_conditions === undefined && this.outputs === undefined) {
            return {};
        }

        if (this.decider_conditions?.length === 0 && this.outputs?.length === 0) {
            return {};
        }

        return {
            decider_conditions: {
                conditions: this.decider_conditions,
                outputs: this.outputs,
                ...(this.else_outputs !== undefined ? { else_outputs: this.else_outputs } : {}),
            },
        };
    }
}