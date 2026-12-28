// Local DTO shape consumed by the Settings screen for the default-account picker
// (docs/planning/07-API-Contract.md section 8 "Account").
export interface AccountOptionDto {
  readonly id: string;
  readonly name: string;
  readonly currency: string;
  readonly status: 'ACTIVE' | 'ARCHIVED';
}

export interface AccountListDto {
  readonly items: readonly AccountOptionDto[];
}
