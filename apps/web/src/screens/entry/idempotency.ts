// Retry-safe idempotency keys for idempotent ledger mutations.
//
// apiPostIdempotent/apiPutIdempotent/apiDeleteIdempotent only return the generated key on a
// successful response; when a request fails (network error, 5xx, ...) the thrown ApiError does
// not carry the key. To be able to retry the SAME submission with the SAME key, this screen
// pre-generates a key with newIdempotencyKey() and passes it explicitly on every attempt:
// identical consecutive failures reuse the stored key, while a different payload/action (a fresh
// submission) gets a brand-new key and therefore never collides with an earlier request hash.
import { newIdempotencyKey } from '../../lib/api-client';

export interface SubmissionKey {
  readonly signature: string;
  readonly key: string;
}

export interface SubmissionKeyClaim {
  readonly state: SubmissionKey;
  readonly options: { readonly idempotencyKey: string };
}

export function submissionSignature(action: string, path: string, body: unknown): string {
  const serialized = body === undefined ? '' : JSON.stringify(body);
  return `${action}|${path}|${serialized}`;
}

export function claimSubmissionKey(
  previous: SubmissionKey | null,
  signature: string,
): SubmissionKeyClaim {
  if (previous !== null && previous.signature === signature) {
    return { state: previous, options: { idempotencyKey: previous.key } };
  }
  const key = newIdempotencyKey();
  const state: SubmissionKey = { signature, key };
  return { state, options: { idempotencyKey: key } };
}
