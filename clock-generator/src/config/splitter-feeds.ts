import type { Config, SplitterFeed } from "./schema";

export function splitterRouteNoteOf(config: Pick<Config, "inserters">): string | undefined {
    if (!config.inserters.some(({ source }) => source.type === "belt" && (source.splitter_feeds?.length ?? 0) > 0)) return undefined;
    return "The plan includes the splitter route. The simulator supplies the downstream belts independently, leaving the clock unchecked across the splitter.";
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
