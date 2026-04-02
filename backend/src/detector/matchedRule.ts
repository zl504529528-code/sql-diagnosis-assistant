import { RuleRecord } from '../db/sqlite.js';

export type MatchedRuleSource = 'custom' | 'fallback' | 'builtin';
export type MatchedRuleMethod = 'regex' | 'keyword' | 'vector' | 'builtin_regex' | 'status_fallback' | 'unknown_fallback';

export interface MatchedRuleMetadata {
  matchedRuleSource: MatchedRuleSource;
  matchedRuleMethod: MatchedRuleMethod;
  matchedRuleName: string;
  matchedRuleTitle: string;
}

export function toCustomRuleMetadata(rule: RuleRecord, method: Extract<MatchedRuleMethod, 'keyword' | 'vector'>): MatchedRuleMetadata {
  return {
    matchedRuleSource: 'custom',
    matchedRuleMethod: method,
    matchedRuleName: rule.name,
    matchedRuleTitle: rule.title
  };
}
