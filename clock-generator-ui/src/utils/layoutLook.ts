/** What the picture of a build shows of its entities. The owner gives a new object for a change, and the picture is drawn anew. */
export interface PictureLook {
    belts: {
        /** The items on the lanes */
        items: boolean;
        /** The arrows that point the way a belt runs */
        direction: boolean;
        /** The dashed links between the two ends of an underground belt */
        links: boolean;
        numbers: boolean;
        /** A colour for each belt on its edges, in place of the colour of its type */
        colours: boolean;
        /** The stack size of each lane, at the number of the belt */
        stacks: boolean;
        /** The items per second carried by each lane at the target setpoint */
        rates: boolean;
    };
    inserters: {
        /** The arrow to the place it drops on */
        drops: boolean;
        /** The ring at the place it picks up from. A selected inserter always has it */
        pickups: boolean;
        label: 'none' | 'filters' | 'numbers' | 'hand';
        /** Inserter keys whose still arm is omitted because a replay layer draws the moving arm */
        hidden_arms?: ReadonlySet<string>;
    };
    machines: { rate: boolean; modules: boolean; speed: boolean; productivity: boolean };
    /** The beacons drawn with their modules: those that reach a selected machine, all, or none. Every other one is a faint outline */
    beacons: 'selected' | 'all' | 'off';
}

export const DEFAULT_LOOK: PictureLook = {
    belts: { items: true, direction: true, links: true, numbers: true, colours: false, stacks: false, rates: false },
    inserters: { drops: true, pickups: false, label: 'none' },
    machines: { rate: true, modules: false, speed: false, productivity: false },
    beacons: 'selected',
};
