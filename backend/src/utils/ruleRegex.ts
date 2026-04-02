const INLINE_CASE_INSENSITIVE_PREFIX = /^\(\?i\)/i;

export function compileRulePattern(pattern: string): RegExp {
  const trimmedPattern = pattern.trim();
  const flags = INLINE_CASE_INSENSITIVE_PREFIX.test(trimmedPattern) ? 'i' : '';
  const normalizedPattern = trimmedPattern.replace(INLINE_CASE_INSENSITIVE_PREFIX, '');
  return new RegExp(normalizedPattern, flags);
}

export function validateRulePatterns(patterns: string[]): { valid: true } | { valid: false; invalidPattern: string } {
  for (const pattern of patterns) {
    try {
      compileRulePattern(pattern);
    } catch {
      return {
        valid: false,
        invalidPattern: pattern
      };
    }
  }

  return { valid: true };
}
