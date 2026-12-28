// Manual exchange-rate DTOs and row shapes (docs/planning/07-API-Contract.md section 7 "Rates",
// section 8 RateCreate/Rate/RateList). Type aliases keep responses assignable to the canonical
// JSON object accepted by recordIdempotencySuccess.
export type Rate = {
  id: string;
  base: string;
  quote: string;
  date: string;
  rate: string;
  source: string;
};

export type RateList = {
  items: Rate[];
};

export type RateRow = {
  id: string;
  base: string;
  quote: string;
  rate_date: string;
  rate: string;
  source: string;
};

export function toRateDto(row: RateRow): Rate {
  return {
    id: row.id,
    base: row.base,
    quote: row.quote,
    date: row.rate_date,
    rate: row.rate,
    source: row.source,
  };
}
