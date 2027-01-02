/**
 * The words of the UI: one word per idea in every string a user reads, and what each means. The Terms popover (⋮ >
 * Terms, and the (i) by the clock table's headers) lists these, so this file is the one source; new copy uses these
 * terms, and `insteadOf` lists the words they replace.
 *
 * Kept as they are: tick, UPS, combinator, insertion limit, Sidecar mod, Configure and Results, Generate, Stack size (of the items on a belt) and
 * "Copy old clock…".
 */

export interface GlossaryEntry {
    id: GlossaryId;
    term: string;
    definition: string;
    /** The words the term replaces in the UI's own text: for whoever writes copy, not shown */
    instead_of?: string;
    /** The definition is not settled yet; the popover says so after the term */
    provisional?: true;
}

export type GlossaryId =
    | 'swing'
    | 'transfer-plan'
    | 'item-transfer'
    | 'source-and-sink'
    | 'inventory'
    | 'output-machine'
    | 'output-swings'
    | 'crafting-cycle'
    | 'output-cycle'
    | 'strategy'
    | 'enable_control_strategy'
    | 'belt_strategy'
    | 'router'
    | 'direct'
    | 'coordinated_sources'
    | 'tuning_method'
    | 'selection'
    | 'unclocked_run'
    | 'planning_run'
    | 'no_clock'
    | 'window-cycle-time'
    | 'repeat-every'
    | 'swings-each-period'
    | 'enable-window'
    | 'full-duty-cycle'
    | 'wakeup'
    | 'start-point'
    | 'copies'
    | 'build'
    | 'your-builds'
    | 'layout'
    | 'layout-view'
    | 'automatic'
    | 'value-override'
    | 'not-clocked'
    | 'region'
    | 'section'
    | 'group'
    | 'share-link'
    | 'clock'
    | 'rank'
    | 'blueprint'
    | 'research-profile'
    | 'template'
    | 'check'
    | 'enable-rule'
    | 'assembling-machine'
    | 'holds-the-rate'
    | 'supply-stop'
    | 'output-blockage'
    | 'recovery'
    | 'simulator'
    | 'hand'
    | 'hand-size'
    | 'setpoint'
    | 'stable'
    | 'steady-state'
    | 'startup-duration'
    | 'oscillates'
    | 'no-lane-check'
    | 'deadlock-risk'
    | 'signal';

/**
 * The glossary's wakeup, in the user's words (the repo glossary's alarm and sleep are maintainer words). Its case of a
 * switched-off inserter is provisional; edit it here, and only here.
 */
const WAKEUP_DEFINITION: string = 'One time the game checks an inserter that is waiting. This happens because a machine it waits on started a '
    + 'craft (inputs), or finished a craft or paid out productivity (outputs), because items or room came at the container it waits on, or because the belt where it waits for items began to move. Each is a small check that moves little or nothing. '
    + 'Fewer wakeups cost less UPS. It counts also when the clock has switched the inserter off. The clock switching an '
    + 'inserter on is not a wakeup: it is counted apart, as a signal. Not counted yet: what wakes an inserter that waits for room at a '
    + 'belt, and the crafts and launches of a rocket silo. The switched-off case is provisional: seen at machines on three '
    + 'builds in Factorio 2.1.24, at a container only in part. Not measured: the cost of that case, and of a wakeup at a '
    + 'container.';

/**
 * The signals a clock sends, in the user's words. A signal here is the game's: the output a decider combinator sends. It is
 * counted once for each enable window that opens on a decider, as the engine counts it (`signalsPerMinuteOf`).
 */
const SIGNAL_DEFINITION: string = 'A signal is the output a decider sends when one of its enable windows opens. It switches on every '
    + 'inserter wired to that decider. Inserters that share a decider share its signals. Each signal costs the game time. '
    + 'How a signal compares with a wakeup is not measured.';

/** In the order the popover lists them */
const GLOSSARY: readonly GlossaryEntry[] = [
    {
        id: 'item-transfer',
        term: 'item transfer',
        definition: 'One move of items from one place to the next. An inserter makes it with a swing. A drill or a recycler puts the '
            + 'items down itself.',
    },
    {
        id: 'source-and-sink',
        term: 'source and sink',
        definition: 'Where a transfer takes items from, and where it puts them.',
    },
    {
        id: 'inventory',
        term: 'inventory',
        definition: 'A set of slots that holds items: a chest, or the input or output of a machine. A belt lane is not an inventory.',
    },
    {
        id: 'swing',
        term: 'swing',
        definition: 'One item transfer by an inserter: it picks items up and drops them.',
        instead_of: 'trip, "hand" for a trip, "swing" for a drill',
    },
    {
        id: 'transfer-plan',
        term: 'transfer plan',
        definition: 'The swings of each inserter and the items of each drill in one period.',
        instead_of: 'swing plan',
    },
    {
        id: 'output-machine',
        term: 'output machine',
        definition: 'A machine that makes the item of the setpoint. A build can have several output machines.',
    },
    {
        id: 'output-swings',
        term: 'output swings',
        definition: 'The swings that take the item of the setpoint out of an output machine. They are counted for each output machine. '
            + 'For an item to destroy, the page counts input swings instead: the swings that bring the item in.',
        instead_of: 'hands brought in',
    },
    {
        id: 'crafting-cycle',
        term: 'output swings in a row',
        definition: 'How many output swings the clock plans one after another for each output machine. '
            + 'The swings of one group can start in one enable window or in several.',
        instead_of: 'crafting cycle, output cycle (for the count)',
    },
    {
        id: 'output-cycle',
        term: 'output cycle',
        definition: 'The part of a period from one group of output swings in a row to the next. '
            + 'For an item to destroy, it runs from one group of input swings in a row to the next. '
            + 'For a fluid setpoint, it is one repeating span of the period for the planned fluid output. '
            + 'A period has one or more equal output cycles. '
            + 'If a machine needs a fraction of a swing in one output cycle, some output cycles have one swing fewer than the others, or no swing.',
        instead_of: 'period part, part of the period, crafting cycle, cycle (bare)',
    },
    {
        id: 'window-cycle-time',
        term: 'period',
        definition: 'The time after which a pattern repeats, in ticks. The period of a clock is the time after which the whole clock '
            + 'starts again. It can include a fraction of a tick. The period has one or more equal output cycles. '
            + 'If a machine needs a fraction of a swing in an output cycle, some output cycles have one swing fewer than the others, or no swing.',
        instead_of: 'window cycle, window cycle time, clock period, LCM, LCM period, cycle (bare)',
    },
    {
        id: 'repeat-every',
        term: 'Repeat every',
        definition: 'The period of the enable windows of one inserter or mining drill. Empty: the period of the clock.',
    },
    {
        id: 'swings-each-period',
        term: 'swings each period',
        definition: 'How many swings an inserter makes in one period of the clock. It can be a fraction: 3/2 is 3 swings in 2 periods.',
        instead_of: 'swings each output cycle',
    },
    {
        id: 'enable-window',
        term: 'enable window',
        definition: 'The ticks of the period in which the clock makes the Enable if condition of an inserter or a mining drill true. '
            + 'It is then switched on. A stretch that runs over the end of the period is one enable window.',
        instead_of: 'wake window, window, clock window, inserter window, enable range',
    },
    {
        id: 'full-duty-cycle',
        term: 'full duty cycle',
        definition: 'An inserter or drill whose item transfers take the whole period, or all of it but its window\'s offset. Its '
            + 'enable windows would have a duty cycle of 1, so the clock leaves it always enabled.',
        instead_of: 'busy',
    },
    {
        id: 'wakeup',
        term: 'wakeup',
        definition: WAKEUP_DEFINITION,
        instead_of: 'wake-up, wake up (as a noun), "one start of an enable window"',
        provisional: true,
    },
    {
        id: 'start-point',
        term: 'start point',
        definition: 'The place in the period where the clock starts.',
        instead_of: '"one start of the clock"',
    },
    {
        id: 'copies',
        term: 'copies',
        definition: 'How many identical builds you put in the game. It can be partial, such as 0.5 or 2.25. Describe only one of them.',
        instead_of: 'units (as the count), copy as any other noun ("Copy" stays a verb: "Copy blueprint")',
    },
    {
        id: 'build',
        term: 'build',
        definition: 'A group of entities in the game, of any number, that together make one product. On the site, a build also has its '
            + 'setpoint, its copies and its overrides. The site keeps your builds in this browser. Save build file puts one in a file.',
        instead_of: 'configuration, config, setup, structure, cell, "build" as a verb',
    },
    {
        id: 'layout',
        term: 'Layout',
        definition: 'A picture of a build from above, drawn from the positions of its entities in the game: its machines, its inserters '
            + 'with their numbers, and the belts the inserters reach. The third view of a build, beside List and Diagram.',
        instead_of: 'map, floor plan, plan view',
    },
    {
        id: 'layout-view',
        term: 'Layout view',
        definition: 'The editor in which you put the entities of a build on a grid, as in the game. The site finds from their positions '
            + 'what each inserter takes and where it puts it. A build that you start in the Layout view, or open in it from a blueprint or an example, '
            + 'stays a build of the Layout view. The form is the other editor: there you type the machines, inserters and belts.',
        instead_of: 'layout editor, builder',
    },
    {
        id: 'not-clocked',
        term: 'not clocked',
        definition: 'A machine of a pasted blueprint that the import gives no row. The Layout draws it at its place, '
            + 'as a grey hatched box with its reason.',
        instead_of: 'unclocked for a machine (the unclocked run is another thing)',
        provisional: true,
    },
    {
        id: 'region',
        term: 'region',
        definition: 'One of several parts of a build that the generator finds to be copies of each other, in the same machines, '
            + 'inserters and belts. The Layout view tints each region.',
        instead_of: 'zone, area, section',
        provisional: true,
    },
    {
        id: 'section',
        term: 'section',
        definition: 'A piece of a build or of a pasted blueprint that you can choose to clock alone. The Layout tints the sections of a paste. '
            + 'The paste dialog lists the groups or copies of each. The Layout view draws what is left out in pale colors.',
        instead_of: 'part, piece of a paste',
    },
    {
        id: 'group',
        term: 'group',
        definition: 'One or more machines you can select together within a section of a pasted blueprint. '
            + 'Inserters join machines in a group. A belt does not join groups. A group can also contain buffer chests and mining drills.',
        instead_of: 'unit',
    },
    {
        id: 'your-builds',
        term: 'Your builds',
        definition: 'The builds kept in this browser, one per name.',
        instead_of: 'Your configurations, library, saved configs',
    },
    {
        id: 'share-link',
        term: 'share link',
        definition: 'A link that carries a build; opening it adds the build to Your builds.',
        instead_of: 'permalink, URL',
    },
    {
        id: 'clock',
        term: 'clock',
        definition: 'The set of combinators that switches your inserters and mining drills on in their enable windows. It repeats '
            + 'every period. The tool makes several and recommends one.',
        instead_of: 'potential clock, alternative, candidate, solution',
    },
    {
        id: 'rank',
        term: 'rank',
        definition: 'The place of a clock in the generator\'s order for a build. Rank 1 is the recommended clock.',
    },
    {
        id: 'blueprint',
        term: 'blueprint',
        definition: 'The Factorio string of a group of entities. You paste one of your build into the generator, and copy one of a clock into the game.',
        instead_of: '"blueprint" for a build or a clock',
    },
    {
        id: 'research-profile',
        term: 'Research profile',
        definition: 'The research numbers of your game, kept in this browser under a name: mining productivity and recipe '
            + 'productivity in percent, and the inserter, bulk inserter and belt stack size bonuses in items. Make one from a '
            + 'template or from another profile, and change its numbers.',
        instead_of: 'research level, technology set, preset',
    },
    {
        id: 'template',
        term: 'Template',
        definition: 'A research profile that the page ships. Its numbers are fixed. There are two: No research, with all numbers 0, and All research. '
            + 'All research holds mining productivity 30000 %, inserter capacity 3, bulk inserter capacity 11 and belt stack size bonus 3. '
            + 'It holds 300 % for every recipe that productivity research changes, the most a recipe can have. '
            + 'A page without a chosen profile starts on All research. '
            + 'Make a profile from a template, and use Revert to go back to its numbers.',
        instead_of: 'default (for a template), preset',
    },
    {
        id: 'value-override',
        term: 'override (of a value)',
        definition: 'A value that you type in place of one that the site calculates, such as the crafting speed of a machine. '
            + 'The clock uses it, and the layout stays the same. Reset takes it back.',
        instead_of: 'manual value, custom value, correction',
    },
    {
        id: 'automatic',
        term: 'Automatic and Set',
        definition: 'Automatic: the site finds the value from your build, and finds it again after each change. The badge AUTO means the same. '
            + 'Set: you gave the value, or it is in the blueprint. It stays until you change it or take it back.',
        instead_of: 'Explicit, stated, inferred (for a value on the page)',
    },
    {
        id: 'check',
        term: 'check',
        definition: 'A test of a build that shows whether it can be clocked. It makes no clocks.',
        instead_of: 'check as a verb, validation, "run a simulation", "re-run the simulation" (in sentences)',
    },
    {
        id: 'enable-rule',
        term: 'Enable Control Strategy override ("override" for short)',
        definition: 'The setting that overrides the Enable Control Strategy of one inserter or drill. The site names it Enabled. Automatic lets the generator '
            + 'choose the strategy. Always on and Clocked decide the control instead.',
        instead_of: 'enable rule, rule, enable control, AUTO, ALWAYS, CLOCKED, CONDITIONAL',
    },
    {
        id: 'assembling-machine',
        term: 'assembling machine',
        definition: 'An ordinary crafting machine: assembling machine 1, 2 or 3 in the Machine field. "Machine" stays the word '
            + 'for any crafting machine.',
        instead_of: 'assembler, machine as a type',
    },
    {
        id: 'holds-the-rate',
        term: 'holds the rate',
        definition: 'The clock holds its expected output in the modeled start checks while supplies remain available. '
            + 'A start-dependent clock can hold here. It can still settle differently from other sampled starts, and be ranked unstable.',
        instead_of: '"meets the target rate", "holds the target rate" (say "holds the setpoint")',
    },
    {
        id: 'supply-stop',
        term: 'supply stop',
        definition: 'A time when one item stops arriving from the belts or chests of a build.',
        instead_of: 'starved, starvation, input loss',
    },
    {
        id: 'output-blockage',
        term: 'output blockage',
        definition: 'A time when one product of a build is not taken away.',
        instead_of: 'jammed, jam, output loss',
    },
    {
        id: 'recovery',
        term: 'recovery',
        definition: 'In the simulator\'s loss trials, the clock goes back to its rate by itself. The trials are a supply stop '
            + 'and an output blockage. A clock that fails one loss is not tried on the others. '
            + 'This is separate from holding the modeled rate and from checks of other sampled starts.',
        instead_of: 'gets back',
    },
    {
        id: 'simulator',
        term: 'simulator',
        definition: 'The tool\'s own model of your build, used to test each clock. It is not Factorio.',
        instead_of: 'simulation, for a button press',
    },
    {
        id: 'hand',
        term: 'hand',
        definition: 'The items that an inserter holds, at most its hand size. A drill or a recycler has no hand.',
        instead_of: 'hand for a swing',
    },
    {
        id: 'hand-size',
        term: 'Hand size',
        definition: 'The most items that an inserter holds. The site finds it from the type of the inserter and the research profile. '
            + 'Stack size is another value: how many items lie on one another on a belt lane.',
        instead_of: 'stack size (of an inserter), stack capacity',
    },
    {
        id: 'setpoint',
        term: 'setpoint',
        definition: 'The item or fluid your build must make, or the item it must destroy, and the rate it must hold, for all copies. '
            + 'The rate is per second. You set it. The clock never changes it. It names one item or fluid. For a recipe with more than one output, you select the output.',
        instead_of: 'target output, target rate, goal',
    },
    {
        id: 'stable',
        term: 'stable',
        definition: 'A clock is stable when it holds your setpoint at steady state. The build also goes back to its '
            + 'rate by itself after a supply stop or an output blockage.',
        instead_of: 'survives backpressure loss',
    },
    {
        id: 'steady-state',
        term: 'steady state',
        definition: 'The condition after the startup duration. The build repeats the same pattern in each period. '
            + 'The output repeats. It is not constant.',
        instead_of: 'warm, warmed up, settled',
    },
    {
        id: 'startup-duration',
        term: 'startup duration',
        definition: 'The time from a start to steady state, in ticks or periods.',
        instead_of: 'startup period, settling time',
    },
    {
        id: 'oscillates',
        term: 'Oscillates',
        definition: 'The status of a clock that makes the setpoint on average, but the output of one or more periods is '
            + 'more than a hand off it. An output that repeats over a few periods, each within a hand, is a steady state '
            + 'and does not have this status.',
        instead_of: 'Underproduces, for a clock that makes the setpoint on average',
    },
    {
        id: 'no-lane-check',
        term: 'No lane check',
        definition: 'The status of a clock with no result from the check of the lanes its copies share. The copies were not run '
            + 'together, so the clock is not stable. The reason is next to the status.',
        instead_of: 'Underproduces, for a clock whose shared lanes were not checked',
    },
    {
        id: 'deadlock-risk',
        term: 'Deadlock risk',
        definition: 'The status of a clock that makes the setpoint, on a build where a rocket silo, car, tank or cargo wagon gets two or more '
            + 'different items. If the build does not use up one of them, it may fill the container and stop the build, so the clock is not stable.',
        instead_of: 'Underproduces, for a clock that makes the setpoint',
    },
    {
        id: 'strategy',
        term: 'strategy',
        definition: 'One of several ways to do a job. The generator chooses the one that fits your build. The full form names '
            + 'the job, for example enable control strategy.',
        instead_of: 'algorithm, clock type',
    },
    {
        id: 'enable_control_strategy',
        term: 'Enable Control Strategy',
        definition: 'How the clock controls one inserter or mining drill: the rule that places its enable windows. Each strategy '
            + 'is named after a practice with a similar timing problem. A router gives each entity its strategy. The site shows '
            + 'a strategy by its name, its tuning method and its selection.',
        instead_of: 'clocking strategy',
    },
    {
        id: 'belt_strategy',
        term: 'belt strategy',
        definition: 'How a belt works in the simulator: Normal or Export. It is not an enable control strategy.',
    },
    {
        id: 'router',
        term: 'Enable Control Strategy Router ("router" for short)',
        definition: 'The rule above the strategies. It gives each inserter and mining drill of the clock an Enable Control Strategy. '
            + 'Or it gives the reason the entity stays always enabled. There are two: Direct and Coordinated Sources. '
            + 'An override other than Automatic decides the entity\'s control before any strategy.',
    },
    {
        id: 'direct',
        term: 'Direct',
        definition: 'The router that gives every inserter and mining drill of the clock the one chosen strategy. An entity the '
            + 'strategy does not control stays always enabled, with its reason.',
    },
    {
        id: 'coordinated_sources',
        term: 'Coordinated Sources',
        definition: 'A source is a machine, belt or chest that inserters take from. The inserters of one source use the enable '
            + 'windows of another clock of the build. All sources use one period: that of the recommended clock, or a '
            + 'shorter one of another stable clock. The generator sets the sources one at a time, from the output upstream. It '
            + 'keeps the setting with the smallest number of wakeups for the full clock.',
    },
    {
        id: 'tuning_method',
        term: 'tuning method',
        definition: 'How the generator finds the enable windows. Calculated: from the numbers of your build. Observed: around what '
            + 'a simulator run of your build moves.',
    },
    {
        id: 'selection',
        term: 'selection',
        definition: 'How the generator gets the clock of a strategy. One version: it makes one clock. Best of N versions: it makes '
            + 'N clocks. It keeps the one with the fewest wakeups that holds the rate. Found by search: it moves the windows '
            + 'through many placements in the simulator. It keeps the best one that holds the rate.',
    },
    {
        id: 'unclocked_run',
        term: 'unclocked run',
        definition: 'A run of your build with no clock: all inserters and mining drills stay on. The generator watches what they do.',
    },
    {
        id: 'planning_run',
        term: 'planning run',
        definition: 'The run of your build that the generator plans a clock on. Its controls enable the inserters and mining drills from the state of the machines, and the enable windows are read from what the run moves.',
        instead_of: 'unclocked run (the run with all inserters and mining drills on)',
    },
    {
        id: 'no_clock',
        term: 'No clock',
        definition: 'The result when the selected clock has no enable windows: all inserters and mining drills stay on, as in the unclocked run. '
            + 'The page gives the rate of the unclocked run against the setpoint, and no blueprint.',
    },
    {
        id: 'signal',
        term: 'signal',
        definition: SIGNAL_DEFINITION,
        instead_of: 'pulse, activation pulse',
    },
];

/** The entries of `focus` first, in that order, then every other entry in the glossary's order */
export function glossaryWithFocus(focus: readonly GlossaryId[]): { related: GlossaryEntry[]; rest: GlossaryEntry[] } {
    const wanted = new Set(focus);
    return {
        related: focus.flatMap(id => GLOSSARY.filter(entry => entry.id === id)),
        rest: GLOSSARY.filter(entry => !wanted.has(entry.id)),
    };
}
