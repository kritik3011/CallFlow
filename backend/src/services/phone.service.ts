export interface PhoneValidationResult {
  isValid: boolean;
  raw: string;
  normalized: string | null;
  tenDigit: string | null;
  display: string | null;
  error?: string;
}

/**
 * Validates and normalizes Indian mobile numbers.
 * Accepts formats such as:
 * - 9876543210
 * - 09876543210
 * - +91 98765-43210
 * - 919876543210
 * - (91) 98765 43210
 * Valid Indian mobile numbers have 10 digits starting with 6, 7, 8, or 9.
 */
export function normalizeIndianPhone(input: unknown): PhoneValidationResult {
  const raw = String(input ?? '').trim();
  if (!raw) {
    return {
      isValid: false,
      raw,
      normalized: null,
      tenDigit: null,
      display: null,
      error: 'Phone number is required',
    };
  }

  // Handle Excel scientific notation or trailing .0 from numeric cells
  let cleaned = raw;
  if (/^\d+\.0+$/.test(cleaned)) {
    cleaned = cleaned.split('.')[0];
  }

  // Strip everything except digits and leading +
  const digitsOnly = cleaned.replace(/\D/g, '');

  let tenDigit = '';
  if (digitsOnly.length === 10) {
    tenDigit = digitsOnly;
  } else if (digitsOnly.length === 11 && digitsOnly.startsWith('0')) {
    tenDigit = digitsOnly.slice(1);
  } else if (digitsOnly.length === 12 && digitsOnly.startsWith('91')) {
    tenDigit = digitsOnly.slice(2);
  } else if (digitsOnly.length === 13 && digitsOnly.startsWith('091')) {
    tenDigit = digitsOnly.slice(3);
  } else {
    return {
      isValid: false,
      raw,
      normalized: null,
      tenDigit: null,
      display: null,
      error: `Invalid Indian mobile length (${digitsOnly.length} digits)`,
    };
  }

  if (!/^[6-9]\d{9}$/.test(tenDigit)) {
    return {
      isValid: false,
      raw,
      normalized: null,
      tenDigit: null,
      display: null,
      error: 'Indian mobile numbers must be 10 digits starting with 6, 7, 8, or 9',
    };
  }

  const normalized = `+91${tenDigit}`;
  const display = `+91 ${tenDigit.slice(0, 5)} ${tenDigit.slice(5)}`;

  return {
    isValid: true,
    raw,
    normalized,
    tenDigit,
    display,
  };
}
