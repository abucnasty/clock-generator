import { Entity } from "./entity";

export type WireColor = "red" | "green";

type CircuitSide = "input" | "output";

export interface WireEndpoint {
    entity: Entity;
    side: CircuitSide;
}

export interface WireConnection {
    color: WireColor;
    from: WireEndpoint;
    to: WireEndpoint;
}

/** [entity_number, connector, entity_number, connector], as stored in a blueprint */
export type BlueprintWire = [number, number, number, number];

function input(entity: Entity): WireEndpoint {
    return { entity, side: "input" };
}

function output(entity: Entity): WireEndpoint {
    return { entity, side: "output" };
}

/** The one connector of an entity without sides, such as a constant combinator: it has the ids of a combinator's input */
function circuit(entity: Entity): WireEndpoint {
    return { entity, side: "input" };
}

// combinator connectors: red/green input are 1/2, red/green output are 3/4
function connectorId(color: WireColor, side: CircuitSide): number {
    return (side === "input" ? 1 : 3) + (color === "green" ? 1 : 0);
}

/** The colour of a circuit connector. Power connectors, 5 and higher, have none. */
function connectorColor(connector: number): WireColor | undefined {
    if (![1, 2, 3, 4].includes(connector)) return undefined;
    return connector % 2 === 1 ? "red" : "green";
}

/** Whether a wire joins a red and a green connector: the game pastes such a blueprint without an error, but leaves the wire out */
function mixesColors([, from_connector, , to_connector]: BlueprintWire): boolean {
    const from = connectorColor(from_connector);
    const to = connectorColor(to_connector);
    return from !== undefined && to !== undefined && from !== to;
}

function connect(color: WireColor, from: WireEndpoint, to: WireEndpoint): WireConnection {
    return { color, from, to };
}

/** Connects each endpoint to the next one */
function chain(color: WireColor, endpoints: WireEndpoint[]): WireConnection[] {
    return endpoints.slice(1).map((to, index) => connect(color, endpoints[index], to));
}

function toBlueprintWire(connection: WireConnection, entityNumber: (entity: Entity) => number): BlueprintWire {
    return [
        entityNumber(connection.from.entity),
        connectorId(connection.color, connection.from.side),
        entityNumber(connection.to.entity),
        connectorId(connection.color, connection.to.side),
    ];
}

export const wire = {
    input,
    output,
    circuit,
    red: (from: WireEndpoint, to: WireEndpoint) => connect("red", from, to),
    green: (from: WireEndpoint, to: WireEndpoint) => connect("green", from, to),
    redChain: (endpoints: WireEndpoint[]) => chain("red", endpoints),
    greenChain: (endpoints: WireEndpoint[]) => chain("green", endpoints),
    toBlueprintWire,
    connectorColor,
    mixesColors,
};
