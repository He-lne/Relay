/**
 * Experimental flags a user may switch on (settings key `experimentalFlags`). Small on purpose; every flag
 * changes real behaviour in code that reads it through src/lib/experimental.ts. Unknown names are rejected by checkValue.
 */
export const EXPERIMENTAL_FLAGS = ["timestampSeconds", "alwaysUnderlineLinks"] as const;
export type ExperimentalFlag = (typeof EXPERIMENTAL_FLAGS)[number];
