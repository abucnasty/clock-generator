import { z } from "zod";
import { rows, value } from "./fields";

/** What one filter of the game tests. It can have no `name`, only a quality and how to compare it. All three are text, also of a mod. */
export const FILTER = { name: value(z.string()), quality: value(z.string()), comparator: value(z.string()) };
/** The filters of an entity with more than one, which the game numbers */
export const FILTER_ROWS = rows({ index: value(z.number()) }, FILTER);
