/**
 * Shared PII Redaction and Sensitive Identifier Masking Utility
 * Masks bank account numbers, emails, phone numbers, card numbers, IBANs,
 * and national IDs before logging, storing, or sending context to AI models.
 */

const SENSITIVE_OBJECT_KEYS = new Set([
  'accountnumber',
  'userid',
  'uid',
  'email',
  'phone',
  'phonenumber',
  'mobile',
  'accesstoken',
  'idtoken',
  'refreshtoken',
  'authorization',
  'password',
  'passcode',
  'secret',
  'apikey',
  'ssn',
  'tin',
  'iban',
  'cardnumber',
]);

/**
 * Masks a bank or financial account number so only the last 4 characters are stored or shown.
 * Example: "0123456789" -> "****6789"
 */
export function maskAccountNumber(raw?: string | null): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return '';
  if (/^\*{4}[a-zA-Z0-9]{1,4}$/.test(cleaned)) return cleaned;
  const alnum = cleaned.replace(/[^a-zA-Z0-9]/g, '');
  if (alnum.length <= 4) {
    return '****';
  }
  return `****${alnum.slice(-4)}`;
}

/**
 * Redacts common PII patterns from free-form text before sending to AI models or logs.
 */
export function redactPiiText(input: string): string {
  if (!input || typeof input !== 'string') return '';
  let out = input;

  // 1. Email addresses
  out = out.replace(
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    '[REDACTED_EMAIL]'
  );

  // 2. Bearer tokens or JWTs
  out = out.replace(
    /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
    'Bearer [REDACTED_TOKEN]'
  );
  out = out.replace(
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    '[REDACTED_TOKEN]'
  );

  // 3. IBAN patterns (2 letters + 2 digits + 11..30 alphanumeric)
  out = out.replace(
    /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g,
    '[REDACTED_IBAN]'
  );

  // 4. Payment card numbers (13 to 19 digits with optional spaces or hyphens)
  out = out.replace(
    /\b(?:\d[ -]*?){13,19}\b/g,
    (match) => {
      const digits = match.replace(/\D/g, '');
      return digits.length >= 13 && digits.length <= 19
        ? `****${digits.slice(-4)}`
        : match;
    }
  );

  // 5. SSN or national ID hyphenated patterns (e.g. 123-45-6789)
  out = out.replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[REDACTED_ID]');

  // 6. International or local phone numbers (avoid matching dd/mm/yyyy or YYYY-MM-DD dates)
  out = out.replace(
    /(?<!\d)(?:\+\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-])\d{3}[\s.-]\d{4}(?!\d)/g,
    '[REDACTED_PHONE]'
  );

  // 7. Long raw account numbers (9 to 12 consecutive digits)
  out = out.replace(/\b\d{9,12}\b/g, (match) => `****${match.slice(-4)}`);

  return out;
}

/**
 * Recursively strips sensitive keys and redacts PII strings from payloads
 * prior to outbound AI requests or diagnostic logging.
 */
export function redactPiiDeep<T>(value: T, depth = 0): T {
  if (depth > 8 || value === null || value === undefined) return value;

  if (typeof value === 'string') {
    return redactPiiText(value) as unknown as T;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactPiiDeep(item, depth + 1)) as unknown as T;
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lowerKey = k.toLowerCase();
      if (SENSITIVE_OBJECT_KEYS.has(lowerKey)) {
        if (lowerKey === 'accountnumber' && typeof v === 'string' && v.trim()) {
          out[k] = maskAccountNumber(v);
        }
        continue;
      }
      out[k] = redactPiiDeep(v, depth + 1);
    }
    return out as T;
  }

  return value;
}
