/**
 * The mark of a rule between fields: every field it reads can have the right type and shape, and the rule refuses what they
 * say together, or against the game data. Spread it into the issue where the rule stands. The page opens a build it saved
 * whatever these rules say (`parseSavedForm`), as the user repairs the build in the form. An issue without the mark is
 * about the shape of one field, and such a build is not opened.
 */
export const BETWEEN_FIELDS = { params: { between_fields: true } } as const;
