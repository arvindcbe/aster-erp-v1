export type Money = {
  amountMinor: bigint;
  currency: string;
};

export function money(amountMinor: bigint, currency = 'INR'): Money {
  return { amountMinor, currency };
}

export function addMoney(a: Money, b: Money): Money {
  if (a.currency !== b.currency) {
    throw new Error(`Currency mismatch: ${a.currency} vs ${b.currency}`);
  }
  return { amountMinor: a.amountMinor + b.amountMinor, currency: a.currency };
}

export function subMoney(a: Money, b: Money): Money {
  if (a.currency !== b.currency) {
    throw new Error(`Currency mismatch: ${a.currency} vs ${b.currency}`);
  }
  return { amountMinor: a.amountMinor - b.amountMinor, currency: a.currency };
}

/**
 * Formats minor units in INR using en-IN grouping (e.g. ₹1,23,456.00).
 */
export function formatMoneyInr(amountMinor: bigint): string {
  const negative = amountMinor < 0n;
  const abs = negative ? -amountMinor : amountMinor;
  const rupees = abs / 100n;
  const paise = (abs % 100n).toString().padStart(2, '0');
  const formattedRupees = new Intl.NumberFormat('en-IN').format(rupees);
  return `${negative ? '-' : ''}₹${formattedRupees}.${paise}`;
}

/**
 * Computes Indian Financial Year label (April–March), e.g. 2026-27.
 */
export function getIndianFyLabel(date: Date, fyStartMonth = 4): string {
  const ist = new Date(date.getTime() + 330 * 60_000);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1;
  const startYear = month >= fyStartMonth ? year : year - 1;
  const endShort = ((startYear + 1) % 100).toString().padStart(2, '0');
  return `${startYear}-${endShort}`;
}

export function formatDateDDMMYYYY(date: Date): string {
  const ist = new Date(date.getTime() + 330 * 60_000);
  const dd = ist.getUTCDate().toString().padStart(2, '0');
  const mm = (ist.getUTCMonth() + 1).toString().padStart(2, '0');
  const yyyy = ist.getUTCFullYear();
  return `${dd}-${mm}-${yyyy}`;
}
