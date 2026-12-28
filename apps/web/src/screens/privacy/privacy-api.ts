// Public privacy endpoints (docs/planning/07-API-Contract.md section 7 System).
// The contact form requires no session and must not trigger authenticated session events.
import { apiPost } from '../../lib/api-client';
import type { PrivacyRequest, PrivacyRequestAccepted } from '../../lib/types';

export function submitPrivacyRequest(body: PrivacyRequest): Promise<PrivacyRequestAccepted> {
  return apiPost<PrivacyRequestAccepted>('/privacy-requests', body, { skipSessionEvents: true });
}
