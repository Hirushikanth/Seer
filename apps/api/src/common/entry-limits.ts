// Entry/Draft input bounds. The contract leaves the tagIds array unbounded but caps stored
// idempotent responses at 16 KB; a cap of 20 tags keeps the largest valid transaction response
// comfortably inside that limit (each tag UUID is 36 characters plus JSON syntax).
export const MAX_TAGS_PER_ENTRY = 20;
