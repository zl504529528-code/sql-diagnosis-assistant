import { SQLLogEntry, ExceptionRecord, getStageFromExecutionStatus, resolveSQLStage } from '../parser/LogEntry.js';
import { DatabaseManager, RuleRecord } from '../db/sqlite.js';
import { MatchedRuleMetadata, toCustomRuleMetadata } from './matchedRule.js';

/**
 * 异常检测器
 * 从 SQL 日志中检测异常类型及对应的 SQL 生命周期阶段
 */
export class ExceptionDetector {
  private static readonly ROOT_CAUSE_NOISE_LINES = [
    /^at\s+\S+\(.*\)$/i,
    /^\.\.\.\s+\d+\s+more$/i,
    /^suppressed:\s*/i,
    /^wrapped by:\s*/i,
    /^query is either failed, killed, or something unexpected happened\.?$/i,
    /^state:\s*[A-Z_]+$/i,
    /^task status:\s*[A-Z_]+$/i,
    /^duration\(ms\):\s*\d+$/i,
  ];

  private static readonly ROOT_CAUSE_NOISE_PHRASES = [
    /^java\.lang\.(exception|runtimeexception|throwable)\b:?/i,
    /^org\.apache\.hive\.service\.cli\.hivesqlexception\b:?/i,
    /^java\.util\.concurrent\.(execution|completion)exception\b:?/i,
    /^operation exception:\s*/i,
    /^execution failed:\s*/i,
    /^failed:\s*/i,
  ];

  private static readonly ROOT_CAUSE_KEY_PHRASES = [
    /out of memory/i,
    /cannot allocate/i,
    /permission denied/i,
    /access denied/i,
    /lock wait timeout/i,
    /deadlock/i,
    /timeout/i,
    /table .* not found/i,
    /column .* not found/i,
    /semanticexception/i,
    /parseexception/i,
    /syntax error/i,
    /invalid column/i,
    /invalid table/i,
    /resource.*limit/i,
    /memory.*exceed/i,
    /gc overhead/i,
    /java heap space/i,
    /cannot resolve/i,
    /failed to/i,
  ];

  private static readonly ROOT_CAUSE_RESOURCE_PHRASES = [
    /memory/i,
    /heap/i,
    /lock/i,
    /table/i,
    /column/i,
    /partition/i,
    /permission/i,
    /resource/i,
    /executor/i,
    /container/i,
    /disk/i,
    /file/i,
    /path/i,
  ];

  constructor(private readonly db?: DatabaseManager) {}

  private static readonly RULE_MATCH_LINE_PATTERNS = [
    /^Query is either failed, killed, or something unexpected happened\.?$/i,
    /^State:\s*[A-Z_]+$/i,
    /^Task status:\s*[A-Z_]+$/i,
    /^Duration\(ms\):\s*\d+$/i,
  ];

  private static readonly RULE_MATCH_INLINE_PATTERNS = [
    /^Operation Exception:\s*/i,
    /^org\.apache\.hive\.service\.cli\.HiveSQLException:\s*/i,
    /^EXECUTION FAILED:\s*/i,
  ];

  private parseExceptionStructure(message: string): {
    summaryLine: string | null;
    causedByChain: string[];
    detailLines: string[];
  } {
    const normalized = this.extractErrorMessage(message);
    if (!normalized) {
      return {
        summaryLine: null,
        causedByChain: [],
        detailLines: []
      };
    }

    const lines = normalized
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.length > 0);

    const summaryLine = lines[0] ?? null;
    const causedByChain: string[] = [];
    const detailLines: string[] = [];

    for (const line of lines.slice(1)) {
      if (/^caused by:/i.test(line)) {
        causedByChain.push(line.replace(/^caused by:\s*/i, '').trim());
        continue;
      }

      detailLines.push(line);
    }

    return {
      summaryLine,
      causedByChain,
      detailLines
    };
  }

  private stripNoisePrefixes(text: string): string {
    let current = text.trim();

    for (const pattern of ExceptionDetector.RULE_MATCH_INLINE_PATTERNS) {
      current = current.replace(pattern, '').trim();
    }

    for (const pattern of ExceptionDetector.ROOT_CAUSE_NOISE_PHRASES) {
      current = current.replace(pattern, '').trim();
    }

    return current;
  }

  private normalizeRootCauseCandidate(text: string): string {
    const stripped = this.stripNoisePrefixes(text)
      .replace(/\bcurrent:\s*\d+[a-z]*\b/gi, ' ')
      .replace(/\blarge memory:\s*\d+[a-z]*\b/gi, ' ')
      .replace(/\b\d+[a-z]*\b/g, ' ')
      .replace(/[(),[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    return stripped;
  }

  private isNoiseLine(line: string): boolean {
    if (!line.trim()) {
      return true;
    }

    return ExceptionDetector.ROOT_CAUSE_NOISE_LINES.some(pattern => pattern.test(line.trim()));
  }

  private scoreRootCauseCandidate(line: string, depth: number): number {
    const trimmed = line.trim();
    if (!trimmed || this.isNoiseLine(trimmed)) {
      return Number.NEGATIVE_INFINITY;
    }

    const normalized = this.normalizeRootCauseCandidate(trimmed);
    if (!normalized) {
      return Number.NEGATIVE_INFINITY;
    }

    let score = 0;

    score += depth * 6;

    if (/:/.test(trimmed)) {
      score += 1;
    }

    if (/\b(error|exception|failed|failure)\b/i.test(trimmed)) {
      score += 2;
    }

    if (/\b[a-z0-9_.]+(Exception|Error)\b/.test(trimmed)) {
      score += 3;
    }

    if (ExceptionDetector.ROOT_CAUSE_KEY_PHRASES.some(pattern => pattern.test(trimmed))) {
      score += 4;
    }

    if (
      ExceptionDetector.ROOT_CAUSE_KEY_PHRASES.some(pattern => pattern.test(trimmed))
      && ExceptionDetector.ROOT_CAUSE_RESOURCE_PHRASES.some(pattern => pattern.test(trimmed))
    ) {
      score += 2;
    }

    if (/^java\.lang\.Exception\b:?$/i.test(trimmed) || /^Exception\b:?$/i.test(trimmed)) {
      score -= 6;
    }

    if (/^(java|org)\.[\w$.]+:(\s*)?$/i.test(trimmed)) {
      score -= 3;
    }

    if (normalized.split(' ').length <= 2) {
      score -= 2;
    }

    return score;
  }

  private extractRootCauseSnippet(message: string): string {
    const parsed = this.parseExceptionStructure(message);
    const candidates: Array<{ raw: string; score: number }> = [];

    if (parsed.summaryLine) {
      candidates.push({
        raw: parsed.summaryLine,
        score: this.scoreRootCauseCandidate(parsed.summaryLine, 1)
      });
    }

    const reversedCausedBy = [...parsed.causedByChain].reverse();
    reversedCausedBy.forEach((line, index) => {
      candidates.push({
        raw: line,
        score: this.scoreRootCauseCandidate(line, reversedCausedBy.length - index + 1)
      });
    });

    parsed.detailLines.forEach(line => {
      candidates.push({
        raw: line,
        score: this.scoreRootCauseCandidate(line, 0)
      });
    });

    const best = candidates
      .filter(candidate => Number.isFinite(candidate.score))
      .sort((left, right) => right.score - left.score)[0];

    if (!best) {
      return this.normalizeMessageForRuleMatch(message);
    }

    const normalized = this.normalizeRootCauseCandidate(best.raw);
    return normalized || this.normalizeMessageForRuleMatch(message);
  }

  private buildRuleMatchText(message: string): string {
    const normalizedMessage = this.normalizeMessageForRuleMatch(message);
    const rootCauseSnippet = this.extractRootCauseSnippet(message);

    if (!rootCauseSnippet) {
      return normalizedMessage;
    }

    if (!normalizedMessage) {
      return rootCauseSnippet;
    }

    if (normalizedMessage === rootCauseSnippet) {
      return normalizedMessage;
    }

    return `${rootCauseSnippet}\n${normalizedMessage}`;
  }

  private buildMatchedException(
    entry: SQLLogEntry,
    rule: RuleRecord,
    matchedRuleMetadata: MatchedRuleMetadata
  ): ExceptionRecord {
    return {
      queryId: entry.queryId,
      sessionHandle: entry.sessionHandle,
      sqlText: entry.sqlText,
      executionStatus: entry.executionStatus,
      durationMs: entry.durationMs,
      startTime: entry.startTime,
      endTime: entry.endTime,
      exceptionType: rule.exceptionType,
      sqlStage: resolveSQLStage(rule.sqlStage, entry.executionStatus),
      errorMessage: this.extractErrorMessage(entry.message),
      severity: rule.severity,
      rootCause: rule.rootCause,
      diagnosisAdvice: rule.diagnosisAdvice,
      ...matchedRuleMetadata,
      createdAt: entry.timestamp,
      sourceNode: entry.sourceNode
    };
  }

  private detectStatusBasedException(entry: SQLLogEntry): ExceptionRecord | null {
    const statusMatch = entry.message.match(/Task status:\s*([A-Z_]+)/i);
    const status = statusMatch?.[1]?.toUpperCase();

    if (!status || status === 'SUCCESS') {
      return null;
    }

    return {
      queryId: entry.queryId,
      sessionHandle: entry.sessionHandle,
      sqlText: entry.sqlText,
      executionStatus: entry.executionStatus,
      durationMs: entry.durationMs,
      startTime: entry.startTime,
      endTime: entry.endTime,
      exceptionType: 'EXECUTION_ERROR',
      sqlStage: 'UNKNOWN',
      errorMessage: this.extractErrorMessage(entry.message),
      severity: status === 'CANCELLED' ? 'MEDIUM' : 'HIGH',
      rootCause: status === 'CANCELLED' ? '任务状态为 CANCELLED。' : `任务状态为 ${status}。`,
      diagnosisAdvice: status === 'CANCELLED'
        ? '检查是否存在人工终止、超时控制或上游依赖中断。'
        : '当前规则库无法匹配，请根据日志上下文信息排查。',
      matchedRuleSource: 'fallback',
      matchedRuleMethod: 'status_fallback',
      matchedRuleName: 'execution-status-fallback',
      matchedRuleTitle: '执行状态兜底规则',
      createdAt: entry.timestamp,
      sourceNode: entry.sourceNode
    };
  }

  /**
   * 检测单条日志是否包含异常
   */
  detectException(entry: SQLLogEntry, configuredRules: RuleRecord[] = []): ExceptionRecord | null {
    // 只处理 ERROR 和 WARN 级别
    if (entry.level !== 'ERROR' && entry.level !== 'WARN') {
      return null;
    }

    const ruleMatchMessage = this.buildRuleMatchText(entry.message);

    const customMatchers: Array<() => { rule: RuleRecord; metadata: MatchedRuleMetadata } | null> = [
      () => {
        const rule = this.db?.findBestKeywordRule(ruleMatchMessage, configuredRules);
        return rule ? { rule, metadata: toCustomRuleMetadata(rule, 'keyword') } : null;
      },
      () => {
        const rule = this.db?.findBestVectorRule(ruleMatchMessage, configuredRules);
        return rule ? { rule, metadata: toCustomRuleMetadata(rule, 'vector') } : null;
      }
    ];

    for (const matcher of customMatchers) {
      const matched = matcher();
      if (matched) {
        return this.buildMatchedException(entry, matched.rule, matched.metadata);
      }
    }

    if (entry.level === 'ERROR') {
      const statusBasedException = this.detectStatusBasedException(entry);
      if (statusBasedException) {
        return statusBasedException;
      }

      return {
        queryId: entry.queryId,
        sessionHandle: entry.sessionHandle,
        sqlText: entry.sqlText,
        executionStatus: entry.executionStatus,
        durationMs: entry.durationMs,
        startTime: entry.startTime,
        endTime: entry.endTime,
        exceptionType: 'UNKNOWN',
        sqlStage: 'UNKNOWN',
        errorMessage: this.extractErrorMessage(entry.message),
        severity: 'MEDIUM',
        rootCause: '未命中任何自定义规则，也没有可用的状态兜底信息。',
        diagnosisAdvice: '查看详细日志定位问题。',
        matchedRuleSource: 'fallback',
        matchedRuleMethod: 'unknown_fallback',
        matchedRuleName: 'unknown-error-fallback',
        matchedRuleTitle: '未知异常兜底规则',
        createdAt: entry.timestamp,
        sourceNode: entry.sourceNode
      };
    }

    return null;
  }

  /**
   * 从错误消息中提取核心错误信息
   */
  private extractErrorMessage(message: string): string {
    const normalized = message.replace(/\r\n/g, '\n').trim();
    if (!normalized) {
      return '';
    }

    const lines = normalized.split('\n');
    const firstLine = lines[0];
    const failedMatch = firstLine.match(/^FAILED:\s*(.+)/i);

    if (failedMatch) {
      lines[0] = failedMatch[1];
    }

    const fullMessage = lines.join('\n').trim();

    if (fullMessage.length > 5000) {
      return fullMessage.substring(0, 5000) + '...';
    }

    return fullMessage;
  }

  private normalizeMessageForRuleMatch(message: string): string {
    const normalized = this.extractErrorMessage(message);
    if (!normalized) {
      return '';
    }

    const cleanedLines = normalized
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.length > 0)
      .filter(line => !ExceptionDetector.RULE_MATCH_LINE_PATTERNS.some(pattern => pattern.test(line)))
      .map(line => {
        let current = line;
        for (const pattern of ExceptionDetector.RULE_MATCH_INLINE_PATTERNS) {
          current = current.replace(pattern, '').trim();
        }
        return current;
      })
      .filter(line => line.length > 0);

    return cleanedLines.join('\n') || normalized;
  }

}
