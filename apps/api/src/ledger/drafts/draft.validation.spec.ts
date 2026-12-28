import { MAX_TAGS_PER_ENTRY } from '../../common/index.js';
import { SeerError } from '../../common/errors/index.js';
import { parseDraftInput } from './draft.validation.js';

function tagIds(count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
  );
}

describe('draft input tag cap', () => {
  it('accepts up to the tag cap and rejects one more with 422 TOO_MANY_ITEMS', () => {
    expect(parseDraftInput({ tagIds: tagIds(MAX_TAGS_PER_ENTRY) }).tagIds).toHaveLength(
      MAX_TAGS_PER_ENTRY,
    );
    try {
      parseDraftInput({ tagIds: tagIds(MAX_TAGS_PER_ENTRY + 1) });
      throw new Error('expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(SeerError);
      const seer = error as SeerError;
      expect(seer.status).toBe(422);
      expect(seer.code).toBe('VALIDATION_FAILED');
      expect(seer.fields?.find((field) => field.path === 'tagIds')?.code).toBe('TOO_MANY_ITEMS');
    }
  });
});
