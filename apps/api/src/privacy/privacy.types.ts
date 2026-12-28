// Privacy contact form DTOs (docs/planning/07-API-Contract.md sections 7 "System" and 8
// PrivacyRequest / PrivacyRequestAccepted).

export interface PrivacyRequestInput {
  readonly contact: string;
  readonly message: string;
}

export type PrivacyRequestAccepted = {
  accepted: true;
};
