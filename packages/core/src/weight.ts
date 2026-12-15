const WEIGHT_REGEX = /^\d{1,9}(\.\d{1,3})?$/;

/**
 * Converts a decimal kilogram string (up to 3 decimal places) to exact integer grams (milligrams/1000).
 * Avoids floating-point rounding when checking dispatch weight tolerance.
 */
export function parseWeightGrams(kgStr: string): bigint {
  const trimmed = kgStr.trim();
  if (!WEIGHT_REGEX.test(trimmed)) {
    throw new Error(`Invalid weight_kg format: "${kgStr}"`);
  }
  const [wholePart = '0', fracPart = ''] = trimmed.split('.');
  const paddedFrac = fracPart.padEnd(3, '0');
  return BigInt(wholePart) * 1000n + BigInt(paddedFrac);
}

export function formatWeightKg(grams: bigint): string {
  const negative = grams < 0n;
  const abs = negative ? -grams : grams;
  const whole = abs / 1000n;
  const frac = (abs % 1000n).toString().padStart(3, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

export function withinWeightTolerance(
  dispatchWeightKg: string,
  receivedWeightKg: string,
  toleranceKg: string,
): boolean {
  const dispatchG = parseWeightGrams(dispatchWeightKg);
  const receivedG = parseWeightGrams(receivedWeightKg);
  const toleranceG = parseWeightGrams(toleranceKg);
  if (dispatchG <= 0n || receivedG <= 0n || toleranceG < 0n) {
    return false;
  }
  const diff = dispatchG >= receivedG ? dispatchG - receivedG : receivedG - dispatchG;
  return diff <= toleranceG;
}
