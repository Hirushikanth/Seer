import { SeerError, mapDatabaseError } from '../common/errors/index.js';

// Lanes' services map database trigger SQLSTATEs and named constraints through the shared
// contract table. A SeerError raised by the service itself is rethrown unchanged; any other
// value without a database mapping propagates untouched.
export async function withMappedDatabaseErrors<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof SeerError) throw error;
    const mapped = mapDatabaseError(error);
    if (mapped !== null) throw mapped;
    throw error;
  }
}
