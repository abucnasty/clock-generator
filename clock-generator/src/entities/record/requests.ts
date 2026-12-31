import { z } from "zod";
import { object, rows, value } from "./fields";
import { FILTER } from "./filter";

const text = value(z.string()), number = value(z.number()), boolean = value(z.boolean());

/** One item that robots bring. With no `type` it is an item. */
const REQUESTS = rows({ index: number, count: number }, {
    ...FILTER, type: text, import_from: text, request_from: text, max_count: number, minimum_delivery_count: number,
});

/** What robots bring to a chest or a tank */
export const REQUEST_FILTERS = object({}, {
    sections: rows({ index: number }, { active: boolean, group: text, multiplier: number, filters: REQUESTS }),
    trash_not_requested: boolean,
});
