import { ItemMap, type ItemRef } from "../../../data/item-ref";
import { FactorioDataService } from "../../../data/factorio-data-service";
import { MachineInput } from "./machine-input";

export class MachineInputs extends ItemMap<MachineInput> {
    getOrThrow(item: ItemRef): MachineInput {
        const input = this.get(item);
        if (input === undefined) throw new Error(`${FactorioDataService.itemErrorLabel(item)} is not a machine input`);
        return input;
    }
}
