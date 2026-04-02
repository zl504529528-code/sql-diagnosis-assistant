export const RULE_VECTOR_DIMENSIONS = 96;

export function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/\r\n/g, '\n')
    .replace(/[^\p{L}\p{N}\s_\-:.]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pushFeature(features: number[], token: string, weight: number) {
  if (!token) {
    return;
  }

  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  const index = Math.abs(hash) % RULE_VECTOR_DIMENSIONS;
  features[index] += weight;
}

export function tokenizeSearchText(text: string): string[] {
  if (!text) {
    return [];
  }

  return text.split(' ').filter(Boolean);
}

function charNgrams(text: string, size: number): string[] {
  if (text.length <= size) {
    return text ? [text] : [];
  }

  const grams: string[] = [];
  for (let i = 0; i <= text.length - size; i += 1) {
    grams.push(text.slice(i, i + size));
  }
  return grams;
}

export function buildRuleSearchDocument(rule: {
  name: string;
  title: string;
  rootCause: string;
  diagnosisAdvice: string;
}): string {
  return [
    rule.name.trim(),
    rule.title.trim(),
    rule.rootCause.trim(),
    rule.diagnosisAdvice.trim()
  ].filter(Boolean).join(' ');
}

export function embedText(text: string): number[] {
  const normalized = normalizeSearchText(text);
  const features = new Array<number>(RULE_VECTOR_DIMENSIONS).fill(0);

  if (!normalized) {
    return features;
  }

  const tokens = tokenizeSearchText(normalized);
  for (const token of tokens) {
    pushFeature(features, `w:${token}`, 2);
    for (const gram of charNgrams(token, 3)) {
      pushFeature(features, `g:${gram}`, 0.5);
    }
  }

  for (let i = 0; i < tokens.length - 1; i += 1) {
    pushFeature(features, `b:${tokens[i]}_${tokens[i + 1]}`, 1.25);
  }

  const compact = normalized.replace(/\s+/g, '');
  for (const gram of charNgrams(compact, 2)) {
    pushFeature(features, `cg2:${gram}`, 1.25);
  }
  for (const gram of charNgrams(compact, 3)) {
    pushFeature(features, `cg3:${gram}`, 0.75);
  }

  let norm = 0;
  for (const value of features) {
    norm += value * value;
  }

  if (norm === 0) {
    return features;
  }

  const scale = Math.sqrt(norm);
  return features.map(value => Number((value / scale).toFixed(6)));
}

export function serializeVector(vector: number[]): string {
  return `[${vector.join(',')}]`;
}
