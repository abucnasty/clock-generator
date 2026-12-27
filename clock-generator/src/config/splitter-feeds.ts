import { sameItem, type ItemRef } from "../data/item-ref";
import type { Config } from "./schema";
import type { SplitterFeed } from "./schema-entities";

export function splitterRouteNoteOf(config: Pick<Config, "inserters">): string | undefined {
    if (!config.inserters.some(({ source }) => source.type === "belt" && (source.splitter_feeds?.length ?? 0) > 0)) return undefined;
    return "The clock counts items that reach these belts through a splitter. The simulator does not move items through the splitter: it fills the belts after it from outside. Check this part of the build in the game.";
}

/** Follow the feeder and its belt when a build is copied or its entity IDs are reassigned. */
export function remapSplitterFeeds<End extends { type: string; id: number }>(
    end: End & { splitter_feeds?: SplitterFeed[] },
    idOf: (kind: "inserters" | "belts", id: number) => number | undefined,
): End {
    if (end.splitter_feeds === undefined) return end;
    const { splitter_feeds, ...source } = end;
    const feeds = splitter_feeds.flatMap(feed => {
        const inserter = idOf("inserters", feed.inserter);
        const belt = idOf("belts", feed.belt);
        return inserter === undefined || belt === undefined ? [] : [{ ...feed, inserter, belt }];
    });
    return { ...source, ...(feeds.length > 0 && { splitter_feeds: feeds }) } as End;
}

/**
 * Whether a splitter feed counts, as the core reads it (build/mod.rs `splitter_feeds`): the lane it names of the belt that its
 * inserter takes from carries the item, and the feeder drops onto the other belt it names. `source_lanes` are the items of the
 * lanes of the belt the inserter takes from, `feeder_sink` is the id of the feeder's sink ("belt:3").
 */
export function splitterFeedCounts(
    feed: SplitterFeed,
    source_belt_id: number,
    source_lanes: readonly (ItemRef | null | undefined)[],
    feeder_sink: string | undefined,
): boolean {
    const item = source_lanes[feed.lane - 1];
    return item != null && sameItem(item, feed.item) && feed.belt !== source_belt_id && feeder_sink === `belt:${feed.belt}`;
}
