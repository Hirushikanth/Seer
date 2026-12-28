// Client-side validation for the public privacy contact form (contract: contact 1-200 chars,
// message 1-4000 chars). Advisory only; the API stays authoritative.
import { countCodePoints } from '../../lib/validation';

export const PRIVACY_CONTACT_MAX = 200;
export const PRIVACY_MESSAGE_MAX = 4000;

export interface PrivacyFieldErrors {
  contact?: string;
  message?: string;
}

export function validatePrivacyRequest(
  contact: string,
  message: string,
): PrivacyFieldErrors {
  const errors: PrivacyFieldErrors = {};
  if (contact === '') {
    errors.contact = 'This field is required.';
  } else if (countCodePoints(contact) > PRIVACY_CONTACT_MAX) {
    errors.contact = `Contact details must be at most ${String(PRIVACY_CONTACT_MAX)} characters.`;
  }
  if (message === '') {
    errors.message = 'This field is required.';
  } else if (countCodePoints(message) > PRIVACY_MESSAGE_MAX) {
    errors.message = `Message must be at most ${String(PRIVACY_MESSAGE_MAX)} characters.`;
  }
  return errors;
}
