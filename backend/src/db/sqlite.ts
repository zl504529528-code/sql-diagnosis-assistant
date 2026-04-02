import Database from 'better-sqlite3';
import { readFileSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { load as loadSqliteVec } from 'sqlite-vec';
import { ExceptionRecord, AssociatedLog, ExceptionStats, SQLStage, ExceptionType, Severity, normalizeSQLStage, resolveSQLStage } from '../parser/LogEntry.js';
import {
  buildRuleSearchDocument,
  embedText,
  normalizeSearchText,
  RULE_VECTOR_DIMENSIONS,
  serializeVector,
  tokenizeSearchText
} from '../utils/textEmbedding.js';

// 规则记录
export interface RuleRecord {
  id?: number;
  name: string;
  exceptionType: ExceptionType;
  sqlStage: SQLStage;
  severity: Severity;
  semanticText?: string;
  title: string;
  rootCause: string;
  diagnosisAdvice: string;
  enabled: boolean;
  priority: number;
  createdAt?: Date;
  updatedAt?: Date;
}

// 诊断记录
export interface DiagnosisRecord {
  id?: number;
  exceptionId: number;
  skillPackage: string;
  diagnosisType: string;
  severity: Severity;
  title: string;
  description?: string;
  details?: Record<string, any>;
  suggestion?: string;
  createdAt?: Date;
}

// 诊断日志记录
export interface DiagnosisLogRecord {
  id?: number;
  diagnosisId: number;
  logType: string;
  content: string;
  createdAt?: Date;
}

export interface OverviewStats {
  recent24hCount: number;
}

export interface RescanDiffStats {
  newExceptions: number;
  changedExceptions: number;
  affectedExceptions: number;
}

export interface ExceptionReplacementItem {
  exception: ExceptionRecord;
  associatedLogs: AssociatedLog[];
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const KEYWORD_MATCH_MIN_OVERLAP = 2;
const KEYWORD_MATCH_STRONG_TOKEN_LENGTH = 5;
const VECTOR_MATCH_MAX_DISTANCE = 0.42;
const VECTOR_MATCH_MIN_DISTANCE_GAP = 0.08;
const FTS_LOW_SIGNAL_TOKENS = new Set([
  'is',
  'or',
  'query',
  'either',
  'failed',
  'killed',
  'something',
  'unexpected',
  'happened',
  'state',
  'error',
  'operation',
  'task',
  'tasks',
  'status',
  'duration',
  'internal',
  'io',
  'ms',
  'memory',
  'runtimeexception',
  'executionexception',
  'hivesqlexception'
]);

export class DatabaseManager {
  private _db: Database.Database;
  private vectorSearchEnabled = false;
  private static readonly RULE_VECTOR_TABLE_SQL =
    `CREATE VIRTUAL TABLE rule_vectors USING vec0(embedding float[${RULE_VECTOR_DIMENSIONS}] distance_metric=cosine)`;

  constructor(dbPath: string = './data/diagnosis.db') {
    this._db = new Database(dbPath);
    this._db.pragma('journal_mode = WAL');
    this.initSchema();
    this.initVectorSearch();
  }

  // 暴露数据库实例给 FileWatcher
  get db(): Database.Database {
    return this._db;
  }

  private initSchema() {
    const distSchemaPath = join(__dirname, 'schema.sql');
    const sourceSchemaPath = join(process.cwd(), 'src', 'db', 'schema.sql');
    const schemaPath = existsSync(distSchemaPath) ? distSchemaPath : sourceSchemaPath;
    const schema = readFileSync(schemaPath, 'utf-8');
    this._db.exec(schema);
    this.ensureExceptionColumns();
    this.ensureRuleSchema();
  }

  private ensureExceptionColumns() {
    const columns = this._db.prepare(`PRAGMA table_info(exceptions)`).all() as Array<{ name: string }>;
    const columnNames = new Set(columns.map(column => column.name));

    if (!columnNames.has('duration_ms')) {
      this._db.exec('ALTER TABLE exceptions ADD COLUMN duration_ms INTEGER');
    }
    if (!columnNames.has('execution_status')) {
      this._db.exec('ALTER TABLE exceptions ADD COLUMN execution_status TEXT');
    }
    if (!columnNames.has('start_time')) {
      this._db.exec('ALTER TABLE exceptions ADD COLUMN start_time DATETIME');
    }
    if (!columnNames.has('end_time')) {
      this._db.exec('ALTER TABLE exceptions ADD COLUMN end_time DATETIME');
    }
    if (!columnNames.has('matched_rule_source')) {
      this._db.exec('ALTER TABLE exceptions ADD COLUMN matched_rule_source TEXT');
    }
    if (!columnNames.has('matched_rule_method')) {
      this._db.exec('ALTER TABLE exceptions ADD COLUMN matched_rule_method TEXT');
    }
    if (!columnNames.has('matched_rule_name')) {
      this._db.exec('ALTER TABLE exceptions ADD COLUMN matched_rule_name TEXT');
    }
    if (!columnNames.has('matched_rule_title')) {
      this._db.exec('ALTER TABLE exceptions ADD COLUMN matched_rule_title TEXT');
    }
    if (!columnNames.has('root_cause')) {
      this._db.exec('ALTER TABLE exceptions ADD COLUMN root_cause TEXT NOT NULL DEFAULT \'\'');
      if (columnNames.has('suggestion')) {
        this._db.exec('UPDATE exceptions SET root_cause = COALESCE(suggestion, \'\') WHERE root_cause = \'\'');
      }
    }
    if (!columnNames.has('diagnosis_advice')) {
      this._db.exec('ALTER TABLE exceptions ADD COLUMN diagnosis_advice TEXT NOT NULL DEFAULT \'\'');
      if (columnNames.has('suggestion')) {
        this._db.exec('UPDATE exceptions SET diagnosis_advice = COALESCE(suggestion, \'\') WHERE diagnosis_advice = \'\'');
      }
    }
  }

  private ensureRuleSchema() {
    const columns = this._db.prepare(`PRAGMA table_info(rules)`).all() as Array<{ name: string }>;
    const columnNames = new Set(columns.map(column => column.name));

    const needsRebuild = columnNames.has('patterns')
      || columnNames.has('suggestion')
      || !columnNames.has('root_cause')
      || !columnNames.has('diagnosis_advice');

    if (needsRebuild) {
      const semanticTextSelect = columnNames.has('semantic_text') ? 'semantic_text' : 'NULL as semantic_text';
      const rootCauseSelect = columnNames.has('root_cause')
        ? 'COALESCE(root_cause, \'\') as root_cause'
        : columnNames.has('suggestion')
          ? 'COALESCE(suggestion, \'\') as root_cause'
          : '\'\' as root_cause';
      const diagnosisAdviceSelect = columnNames.has('diagnosis_advice')
        ? 'COALESCE(diagnosis_advice, \'\') as diagnosis_advice'
        : columnNames.has('suggestion')
          ? 'COALESCE(suggestion, \'\') as diagnosis_advice'
          : '\'\' as diagnosis_advice';

      this._db.exec(`
        ALTER TABLE rules RENAME TO rules_legacy_migration;

        CREATE TABLE rules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          exception_type TEXT NOT NULL,
          sql_stage TEXT NOT NULL,
          severity TEXT NOT NULL,
          semantic_text TEXT,
          title TEXT NOT NULL,
          root_cause TEXT NOT NULL,
          diagnosis_advice TEXT NOT NULL,
          enabled INTEGER DEFAULT 1,
          priority INTEGER DEFAULT 0,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME
        );

        INSERT INTO rules (
          id, name, exception_type, sql_stage, severity, semantic_text, title, root_cause, diagnosis_advice, enabled, priority, created_at, updated_at
        )
        SELECT
          id,
          name,
          exception_type,
          sql_stage,
          severity,
          ${semanticTextSelect},
          title,
          ${rootCauseSelect},
          ${diagnosisAdviceSelect},
          enabled,
          priority,
          created_at,
          updated_at
        FROM rules_legacy_migration;

        DROP TABLE rules_legacy_migration;
        CREATE INDEX IF NOT EXISTS idx_rules_type ON rules(exception_type);
        CREATE INDEX IF NOT EXISTS idx_rules_enabled ON rules(enabled);
        CREATE INDEX IF NOT EXISTS idx_rules_priority ON rules(priority DESC);
      `);
      return;
    }

    if (!columnNames.has('semantic_text')) {
      this._db.exec('ALTER TABLE rules ADD COLUMN semantic_text TEXT');
    }
  }

  private initVectorSearch() {
    this._db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS rule_search_fts
      USING fts5(
        name,
        title,
        root_cause,
        diagnosis_advice,
        tokenize = 'unicode61 remove_diacritics 2'
      )
    `);

    try {
      loadSqliteVec(this._db as unknown as { loadExtension(file: string, entrypoint?: string): void });
      this.ensureRuleVectorTable();
      this.vectorSearchEnabled = true;
      this.rebuildRuleSearchIndexes();
    } catch (error) {
      this.vectorSearchEnabled = false;
      this.rebuildKeywordIndex();
      console.warn('sqlite-vec unavailable, fallback to FTS5 keyword matching:', error);
    }
  }

  isVectorSearchAvailable(): boolean {
    return this.vectorSearchEnabled;
  }

  findBestKeywordRule(message: string, rules: RuleRecord[]): RuleRecord | null {
    const ftsQuery = this.buildFtsQuery(message);
    if (!ftsQuery || rules.length === 0) {
      return null;
    }

    const enabledRulesById = new Map<number, RuleRecord>();
    for (const rule of rules) {
      if (rule.id !== undefined && rule.enabled) {
        enabledRulesById.set(rule.id, rule);
      }
    }

    const rows = this._db.prepare(`
      SELECT rowid as rule_id, bm25(rule_search_fts, 8.0, 5.0, 3.0, 2.0) as score
      FROM rule_search_fts
      WHERE rule_search_fts MATCH ?
      ORDER BY score ASC
      LIMIT 5
    `).all(ftsQuery) as Array<{ rule_id: number; score: number }>;

    const rankedRows = rows.filter(row => enabledRulesById.has(row.rule_id));
    if (rankedRows.length === 0) {
      return null;
    }

    const top1 = rankedRows[0];
    const top2 = rankedRows[1];
    if (top2 && Math.abs(top2.score - top1.score) < 0.05) {
      return null;
    }

    const bestRule = enabledRulesById.get(top1.rule_id) ?? null;
    if (!bestRule || !this.isKeywordRuleSpecificEnough(message, bestRule)) {
      return null;
    }

    return bestRule;
  }

  findBestVectorRule(
    message: string,
    rules: RuleRecord[],
    maxDistance = VECTOR_MATCH_MAX_DISTANCE,
    minDistanceGap = VECTOR_MATCH_MIN_DISTANCE_GAP
  ): RuleRecord | null {
    if (!this.vectorSearchEnabled || rules.length === 0) {
      return null;
    }

    const rows = this._db.prepare(`
      SELECT rowid as rule_id, distance
      FROM rule_vectors
      WHERE embedding MATCH ?
      ORDER BY distance ASC
      LIMIT 5
    `).all(serializeVector(embedText(message))) as Array<{ rule_id: number; distance: number }>;

    if (rows.length === 0) {
      return null;
    }

    const rulesById = new Map<number, RuleRecord>();
    for (const rule of rules) {
      if (rule.id !== undefined && rule.enabled) {
        rulesById.set(rule.id, rule);
      }
    }

    const rankedRows = rows.filter(row => rulesById.has(row.rule_id));
    if (rankedRows.length === 0) {
      return null;
    }

    const top1 = rankedRows[0];
    if (top1.distance > maxDistance) {
      return null;
    }

    const top2 = rankedRows[1];
    if (top2 && (top2.distance - top1.distance) < minDistanceGap) {
      return null;
    }

    const bestRule = rulesById.get(top1.rule_id) ?? null;
    if (!bestRule || !this.isVectorRuleSpecificEnough(message, bestRule)) {
      return null;
    }

    return bestRule;
  }

  private rebuildRuleSearchIndexes() {
    this.rebuildKeywordIndex();
    this.rebuildRuleVectorIndex();
  }

  private ensureRuleVectorTable() {
    const existing = this._db.prepare(`
      SELECT sql
      FROM sqlite_master
      WHERE type = 'table' AND name = 'rule_vectors'
    `).get() as { sql?: string } | undefined;

    if (existing?.sql?.includes('distance_metric=cosine')) {
      return;
    }

    this._db.exec('DROP TABLE IF EXISTS rule_vectors');
    this._db.exec(DatabaseManager.RULE_VECTOR_TABLE_SQL);
  }

  private rebuildKeywordIndex() {
    this._db.exec('DELETE FROM rule_search_fts');
    const rules = this.getAllRules();
    for (const rule of rules) {
      this.syncRuleKeywordIndex(rule);
    }
  }

  private rebuildRuleVectorIndex() {
    if (!this.vectorSearchEnabled) {
      return;
    }

    this._db.exec('DELETE FROM rule_vectors');
    const rules = this.getAllRules();
    for (const rule of rules) {
      this.syncRuleVectorIndex(rule);
    }
  }

  private syncRuleKeywordIndex(rule: RuleRecord) {
    if (rule.id === undefined) {
      return;
    }

    this._db.exec(`DELETE FROM rule_search_fts WHERE rowid = ${rule.id}`);

    if (!rule.enabled) {
      return;
    }

    this._db.prepare(`
      INSERT INTO rule_search_fts(rowid, name, title, root_cause, diagnosis_advice)
      VALUES (?, ?, ?, ?, ?)
    `).run(rule.id, rule.name, rule.title, rule.rootCause, rule.diagnosisAdvice);
  }

  private syncRuleVectorIndex(rule: RuleRecord) {
    if (!this.vectorSearchEnabled || rule.id === undefined) {
      return;
    }

    this._db.exec(`DELETE FROM rule_vectors WHERE rowid = ${rule.id}`);

    if (!rule.enabled) {
      return;
    }

    const vector = serializeVector(embedText(buildRuleSearchDocument({
      name: rule.name,
      title: rule.title,
      rootCause: rule.rootCause,
      diagnosisAdvice: rule.diagnosisAdvice
    })));
    this._db.prepare(`INSERT INTO rule_vectors(rowid, embedding) VALUES (${rule.id}, ?)`).run(vector);
  }

  private removeRuleSearchIndexes(rule: RuleRecord) {
    if (rule.id === undefined) {
      return;
    }

    this._db.exec(`DELETE FROM rule_search_fts WHERE rowid = ${rule.id}`);
    if (this.vectorSearchEnabled) {
      this._db.exec(`DELETE FROM rule_vectors WHERE rowid = ${rule.id}`);
    }
  }

  private buildFtsQuery(message: string): string | null {
    const normalizedTokens = this.getSearchTokens(message);
    const informativeTokens = normalizedTokens.filter(token => !FTS_LOW_SIGNAL_TOKENS.has(token));
    const tokens = [...new Set(informativeTokens)];

    if (tokens.length === 0) {
      tokens.push(...new Set(normalizedTokens));
    }

    if (tokens.length === 0) {
      return null;
    }

    return tokens.map(token => `"${token.replace(/"/g, '""')}"`).join(' OR ');
  }

  private getSearchTokens(text: string): string[] {
    return tokenizeSearchText(normalizeSearchText(text))
      .map(token => token.replace(/^[.:-]+|[.:-]+$/g, ''))
      .filter(token => token.length >= 3)
      .filter(token => /[\p{L}]/u.test(token));
  }

  private isKeywordRuleSpecificEnough(message: string, rule: RuleRecord): boolean {
    const messageTokens = [...new Set(
      this.getSearchTokens(message).filter(token => !FTS_LOW_SIGNAL_TOKENS.has(token))
    )];
    const ruleTokens = new Set(
      this.getSearchTokens([rule.name, rule.title].join(' '))
        .filter(token => !FTS_LOW_SIGNAL_TOKENS.has(token))
    );
    const overlaps = messageTokens.filter(token => ruleTokens.has(token));

    const strongOverlaps = overlaps.filter(token => token.length >= KEYWORD_MATCH_STRONG_TOKEN_LENGTH || token.includes('.'));

    if (strongOverlaps.length > 0) {
      return true;
    }

    return overlaps.length >= KEYWORD_MATCH_MIN_OVERLAP + 1;
  }

  private isVectorRuleSpecificEnough(message: string, rule: RuleRecord): boolean {
    const messageTokens = [...new Set(
      this.getSearchTokens(message).filter(token => !FTS_LOW_SIGNAL_TOKENS.has(token))
    )];
    const ruleTokens = new Set(
      this.getSearchTokens([rule.name, rule.title].join(' '))
        .filter(token => !FTS_LOW_SIGNAL_TOKENS.has(token))
    );
    const overlaps = messageTokens.filter(token => ruleTokens.has(token));
    const strongOverlaps = overlaps.filter(token => token.length >= KEYWORD_MATCH_STRONG_TOKEN_LENGTH || token.includes('.'));

    return strongOverlaps.length > 0 || overlaps.length >= KEYWORD_MATCH_MIN_OVERLAP + 1;
  }

  /**
   * 保存异常记录
   */
  saveException(exception: ExceptionRecord): number {
    const stmt = this._db.prepare(`
      INSERT INTO exceptions (
        query_id, session_handle, sql_text, execution_status, duration_ms, start_time, end_time,
        exception_type, sql_stage, error_message, severity, root_cause, diagnosis_advice, matched_rule_source, matched_rule_method, matched_rule_name, matched_rule_title, created_at, source_file, source_node
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(...this.toExceptionInsertParams(exception));

    return result.lastInsertRowid as number;
  }

  /**
   * 批量保存关联日志
   */
  saveAssociatedLogs(logs: AssociatedLog[]): void {
    const stmt = this._db.prepare(`
      INSERT INTO associated_logs (
        exception_id, log_level, logger, message, thread, source, timestamp
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const insertMany = this._db.transaction((logs: AssociatedLog[]) => {
      for (const log of logs) {
        stmt.run(
          log.exceptionId,
          log.level,
          log.logger,
          log.message,
          log.thread,
          log.source,
          log.timestamp.toISOString()
        );
      }
    });

    insertMany(logs);
  }

  /**
   * 清空异常扫描结果，用于按规则全量重扫
   */
  clearExceptionData(): void {
    const clear = this._db.transaction(() => {
      this._db.prepare('DELETE FROM diagnosis_logs').run();
      this._db.prepare('DELETE FROM diagnosis').run();
      this._db.prepare('DELETE FROM associated_logs').run();
      this._db.prepare('DELETE FROM exceptions').run();
    });

    clear();
  }

  replaceExceptionData(items: ExceptionReplacementItem[]): void {
    const insertException = this._db.prepare(`
      INSERT INTO exceptions (
        query_id, session_handle, sql_text, execution_status, duration_ms, start_time, end_time,
        exception_type, sql_stage, error_message, severity, root_cause, diagnosis_advice, matched_rule_source, matched_rule_method, matched_rule_name, matched_rule_title, created_at, source_file, source_node
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertAssociatedLog = this._db.prepare(`
      INSERT INTO associated_logs (
        exception_id, log_level, logger, message, thread, source, timestamp
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const replace = this._db.transaction((payload: ExceptionReplacementItem[]) => {
      this._db.prepare('DELETE FROM diagnosis_logs').run();
      this._db.prepare('DELETE FROM diagnosis').run();
      this._db.prepare('DELETE FROM associated_logs').run();
      this._db.prepare('DELETE FROM exceptions').run();

      for (const item of payload) {
        const exception = item.exception;
        const result = insertException.run(...this.toExceptionInsertParams(exception));

        const exceptionId = result.lastInsertRowid as number;

        for (const log of item.associatedLogs) {
          insertAssociatedLog.run(
            exceptionId,
            log.level,
            log.logger,
            log.message,
            log.thread,
            log.source,
            log.timestamp.toISOString()
          );
        }
      }
    });

    replace(items);
  }

  listAllExceptions(): ExceptionRecord[] {
    const rows = this._db.prepare('SELECT * FROM exceptions ORDER BY created_at ASC, id ASC').all() as any[];

    return rows.map(row => this.rowToException(row));
  }

  /**
   * 获取异常列表
   */
  getExceptions(options: {
    type?: string;
    severity?: string;
    search?: string;
    page?: number;
    limit?: number;
    startDate?: Date;
    endDate?: Date;
  }): { data: ExceptionRecord[]; total: number } {
    const { type, severity, search, page = 1, limit = 20, startDate, endDate } = options;

    let whereClause = '1=1';
    const params: any[] = [];

    if (type) {
      whereClause += ' AND exception_type = ?';
      params.push(type);
    }
    if (severity) {
      whereClause += ' AND severity = ?';
      params.push(severity);
    }
    if (search) {
      whereClause += ' AND (query_id LIKE ? OR error_message LIKE ? OR sql_text LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (startDate) {
      whereClause += ' AND created_at >= ?';
      params.push(startDate.toISOString());
    }
    if (endDate) {
      whereClause += ' AND created_at <= ?';
      params.push(endDate.toISOString());
    }

    const countStmt = this._db.prepare(`SELECT COUNT(*) as count FROM exceptions WHERE ${whereClause}`);
    const total = (countStmt.get(...params) as { count: number }).count;

    const offset = (page - 1) * limit;
    const dataStmt = this._db.prepare(`
      SELECT * FROM exceptions
      WHERE ${whereClause}
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `);

    const rows = dataStmt.all(...params, limit, offset) as any[];

    const data = rows.map(row => this.rowToException(row));

    return { data, total };
  }

  /**
   * 获取异常详情
   */
  getExceptionById(id: number): ExceptionRecord | null {
    const stmt = this._db.prepare('SELECT * FROM exceptions WHERE id = ?');
    const row = stmt.get(id) as any;

    if (!row) return null;

    return this.rowToException(row);
  }

  /**
   * 获取异常关联日志
   */
  getAssociatedLogs(exceptionId: number): { serverLogs: AssociatedLog[]; executorLogs: AssociatedLog[] } {
    const stmt = this._db.prepare(`
      SELECT * FROM associated_logs
      WHERE exception_id = ?
      ORDER BY timestamp ASC
    `);

    const rows = stmt.all(exceptionId) as any[];

    const serverLogs: AssociatedLog[] = [];
    const executorLogs: AssociatedLog[] = [];

    rows.forEach(row => {
      const log: AssociatedLog = {
        id: row.id,
        exceptionId: row.exception_id,
        timestamp: new Date(row.timestamp),
        level: row.log_level,
        logger: row.logger,
        message: row.message,
        thread: row.thread,
        source: row.source as 'server' | 'executor'
      };

      if (row.source === 'server') {
        serverLogs.push(log);
      } else {
        executorLogs.push(log);
      }
    });

    return { serverLogs, executorLogs };
  }

  /**
   * 获取异常统计
   */
  getExceptionStats(options: { startDate?: Date; endDate?: Date }): ExceptionStats[] {
    const { startDate, endDate } = options;

    let whereClause = '1=1';
    const params: any[] = [];

    if (startDate) {
      whereClause += ' AND created_at >= ?';
      params.push(startDate.toISOString());
    }
    if (endDate) {
      whereClause += ' AND created_at <= ?';
      params.push(endDate.toISOString());
    }

    const stmt = this._db.prepare(`
      SELECT exception_type, COUNT(*) as count, severity
      FROM exceptions
      WHERE ${whereClause}
      GROUP BY exception_type, severity
      ORDER BY count DESC
    `);

    return stmt.all(...params) as ExceptionStats[];
  }

  getOverviewStats(): OverviewStats {
    const recent24hStart = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const recent24hStmt = this._db.prepare(`
      SELECT COUNT(*) as count
      FROM exceptions
      WHERE created_at >= ?
    `);

    const recent24hCount = (recent24hStmt.get(recent24hStart) as { count: number }).count;

    return { recent24hCount };
  }

  /**
   * 检查是否已存在相同的异常
   */
  existsException(queryId: string, exceptionType: string, createdAt: Date): boolean {
    const stmt = this._db.prepare(`
      SELECT 1 FROM exceptions
      WHERE query_id = ? AND exception_type = ?
      AND created_at >= ? AND created_at < ?
    `);

    const dateStr = createdAt.toISOString().split('T')[0];
    const startOfDay = new Date(dateStr);
    const endOfDay = new Date(dateStr + 'T23:59:59.999Z');

    const exists = stmt.get(queryId, exceptionType, startOfDay.toISOString(), endOfDay.toISOString());
    return !!exists;
  }

  diffExceptions(previous: ExceptionRecord[], next: ExceptionRecord[]): RescanDiffStats {
    const previousByKey = new Map<string, string>();
    const nextKeys = new Set<string>();
    let changedExceptions = 0;
    let newExceptions = 0;

    for (const item of previous) {
      previousByKey.set(this.getExceptionIdentityKey(item), this.getExceptionContentSignature(item));
    }

    for (const item of next) {
      const key = this.getExceptionIdentityKey(item);
      const signature = this.getExceptionContentSignature(item);
      nextKeys.add(key);

      const existingSignature = previousByKey.get(key);
      if (!existingSignature) {
        newExceptions += 1;
        continue;
      }

      if (existingSignature !== signature) {
        changedExceptions += 1;
      }
    }

    return {
      newExceptions,
      changedExceptions,
      affectedExceptions: newExceptions + changedExceptions
    };
  }

  // ==================== 规则管理 ====================

  /**
   * 保存规则
   */
  saveRule(rule: RuleRecord): number {
    const stmt = this._db.prepare(`
      INSERT INTO rules (name, exception_type, sql_stage, severity, semantic_text, title, root_cause, diagnosis_advice, enabled, priority)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
      rule.name,
      rule.exceptionType,
      rule.sqlStage,
      rule.severity,
      rule.semanticText?.trim() || null,
      rule.title,
      rule.rootCause,
      rule.diagnosisAdvice,
      rule.enabled ? 1 : 0,
      rule.priority
    );

    const ruleId = result.lastInsertRowid as number;
    const savedRule = this.getRuleById(ruleId);
    if (savedRule) {
      this.syncRuleKeywordIndex(savedRule);
      this.syncRuleVectorIndex(savedRule);
    }

    return ruleId;
  }

  /**
   * 获取所有启用的规则（按优先级排序）
   */
  getEnabledRules(): RuleRecord[] {
    const stmt = this._db.prepare(`
      SELECT * FROM rules WHERE enabled = 1 ORDER BY priority DESC
    `);

    const rows = stmt.all() as any[];
    return rows.map(row => this.rowToRule(row));
  }

  /**
   * 获取所有规则
   */
  getAllRules(): RuleRecord[] {
    const stmt = this._db.prepare(`
      SELECT * FROM rules ORDER BY priority DESC, created_at DESC
    `);

    const rows = stmt.all() as any[];
    return rows.map(row => this.rowToRule(row));
  }

  /**
   * 获取规则详情
   */
  getRuleById(id: number): RuleRecord | null {
    const stmt = this._db.prepare('SELECT * FROM rules WHERE id = ?');
    const row = stmt.get(id) as any;

    if (!row) return null;
    return this.rowToRule(row);
  }

  /**
   * 更新规则
   */
  updateRule(id: number, rule: Partial<RuleRecord>): boolean {
    const fields: string[] = [];
    const values: any[] = [];

    if (rule.name !== undefined) { fields.push('name = ?'); values.push(rule.name); }
    if (rule.exceptionType !== undefined) { fields.push('exception_type = ?'); values.push(rule.exceptionType); }
    if (rule.sqlStage !== undefined) { fields.push('sql_stage = ?'); values.push(rule.sqlStage); }
    if (rule.severity !== undefined) { fields.push('severity = ?'); values.push(rule.severity); }
    if (rule.semanticText !== undefined) { fields.push('semantic_text = ?'); values.push(rule.semanticText?.trim() || null); }
    if (rule.title !== undefined) { fields.push('title = ?'); values.push(rule.title); }
    if (rule.rootCause !== undefined) { fields.push('root_cause = ?'); values.push(rule.rootCause); }
    if (rule.diagnosisAdvice !== undefined) { fields.push('diagnosis_advice = ?'); values.push(rule.diagnosisAdvice); }
    if (rule.enabled !== undefined) { fields.push('enabled = ?'); values.push(rule.enabled ? 1 : 0); }
    if (rule.priority !== undefined) { fields.push('priority = ?'); values.push(rule.priority); }

    if (fields.length === 0) return false;

    fields.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(id);

    const stmt = this._db.prepare(`UPDATE rules SET ${fields.join(', ')} WHERE id = ?`);
    const result = stmt.run(...values);

    const updated = result.changes > 0;
    if (updated) {
      const updatedRule = this.getRuleById(id);
      if (updatedRule) {
        this.syncRuleKeywordIndex(updatedRule);
        this.syncRuleVectorIndex(updatedRule);
      }
    }

    return updated;
  }

  /**
   * 删除规则
   */
  deleteRule(id: number): boolean {
    const existingRule = this.getRuleById(id);
    const stmt = this._db.prepare('DELETE FROM rules WHERE id = ?');
    const result = stmt.run(id);
    if (result.changes > 0 && existingRule) {
      this.removeRuleSearchIndexes(existingRule);
    }
    return result.changes > 0;
  }

  /**
   * 更新规则优先级
   */
  updateRulePriorities(priorities: { id: number; priority: number }[]): void {
    const stmt = this._db.prepare('UPDATE rules SET priority = ? WHERE id = ?');
    const updateMany = this._db.transaction((priorities: { id: number; priority: number }[]) => {
      for (const p of priorities) {
        stmt.run(p.priority, p.id);
      }
    });
    updateMany(priorities);
  }

  private rowToRule(row: any): RuleRecord {
    return {
      id: row.id,
      name: row.name,
      exceptionType: row.exception_type as ExceptionType,
      sqlStage: normalizeSQLStage(row.sql_stage),
      severity: row.severity as Severity,
      semanticText: row.semantic_text ?? undefined,
      title: row.title,
      rootCause: row.root_cause ?? row.suggestion ?? '',
      diagnosisAdvice: row.diagnosis_advice ?? row.suggestion ?? '',
      enabled: row.enabled === 1,
      priority: row.priority,
      createdAt: row.created_at ? new Date(row.created_at) : undefined,
      updatedAt: row.updated_at ? new Date(row.updated_at) : undefined
    };
  }

  private rowToException(row: any): ExceptionRecord {
    return {
      id: row.id,
      queryId: row.query_id,
      sessionHandle: row.session_handle,
      sqlText: row.sql_text,
      executionStatus: row.execution_status ?? undefined,
      durationMs: row.duration_ms ?? undefined,
      startTime: row.start_time ? new Date(row.start_time) : undefined,
      endTime: row.end_time ? new Date(row.end_time) : undefined,
      exceptionType: row.exception_type,
      sqlStage: resolveSQLStage(row.sql_stage, row.execution_status),
      errorMessage: row.error_message,
      severity: row.severity,
      rootCause: row.root_cause ?? row.suggestion ?? '',
      diagnosisAdvice: row.diagnosis_advice ?? row.suggestion ?? '',
      matchedRuleSource: row.matched_rule_source ?? undefined,
      matchedRuleMethod: row.matched_rule_method ?? undefined,
      matchedRuleName: row.matched_rule_name ?? undefined,
      matchedRuleTitle: row.matched_rule_title ?? undefined,
      createdAt: new Date(row.created_at),
      sourceFile: row.source_file,
      sourceNode: row.source_node
    };
  }

  private toExceptionInsertParams(exception: ExceptionRecord): unknown[] {
    return [
      exception.queryId ?? null,
      exception.sessionHandle ?? null,
      exception.sqlText ?? null,
      exception.executionStatus ?? null,
      exception.durationMs ?? null,
      exception.startTime ? exception.startTime.toISOString() : null,
      exception.endTime ? exception.endTime.toISOString() : null,
      exception.exceptionType,
      normalizeSQLStage(exception.sqlStage),
      exception.errorMessage,
      exception.severity,
      exception.rootCause,
      exception.diagnosisAdvice,
      exception.matchedRuleSource ?? null,
      exception.matchedRuleMethod ?? null,
      exception.matchedRuleName ?? null,
      exception.matchedRuleTitle ?? null,
      exception.createdAt.toISOString(),
      exception.sourceFile ?? null,
      exception.sourceNode ?? null
    ];
  }

  private getExceptionIdentityKey(exception: ExceptionRecord): string {
    const createdAt = exception.createdAt instanceof Date
      ? exception.createdAt.toISOString()
      : new Date(exception.createdAt).toISOString();

    return [
      exception.queryId || '',
      exception.sessionHandle || '',
      exception.exceptionType,
      createdAt,
    ].join('|');
  }

  private getExceptionContentSignature(exception: ExceptionRecord): string {
    return JSON.stringify({
      sqlStage: normalizeSQLStage(exception.sqlStage),
      executionStatus: exception.executionStatus || '',
      severity: exception.severity,
      errorMessage: exception.errorMessage || '',
      rootCause: exception.rootCause || '',
      diagnosisAdvice: exception.diagnosisAdvice || '',
      matchedRuleSource: exception.matchedRuleSource || '',
      matchedRuleMethod: exception.matchedRuleMethod || '',
      matchedRuleName: exception.matchedRuleName || '',
      matchedRuleTitle: exception.matchedRuleTitle || '',
      durationMs: exception.durationMs ?? null,
      sourceNode: exception.sourceNode || '',
      sqlText: exception.sqlText || '',
    });
  }

  // ==================== 诊断管理 ====================

  /**
   * 保存诊断结果
   */
  saveDiagnosis(diagnosis: DiagnosisRecord): number {
    const stmt = this._db.prepare(`
      INSERT INTO diagnosis (exception_id, skill_package, diagnosis_type, severity, title, description, details, suggestion)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
      diagnosis.exceptionId,
      diagnosis.skillPackage,
      diagnosis.diagnosisType,
      diagnosis.severity,
      diagnosis.title,
      diagnosis.description || null,
      diagnosis.details ? JSON.stringify(diagnosis.details) : null,
      diagnosis.suggestion || null
    );

    return result.lastInsertRowid as number;
  }

  /**
   * 获取异常的诊断结果
   */
  getDiagnoses(exceptionId: number): DiagnosisRecord[] {
    const stmt = this._db.prepare(`
      SELECT * FROM diagnosis WHERE exception_id = ? ORDER BY severity, created_at DESC
    `);

    const rows = stmt.all(exceptionId) as any[];
    return rows.map(row => this.rowToDiagnosis(row));
  }

  /**
   * 获取所有诊断结果（按技能包筛选）
   */
  getAllDiagnoses(options: { skillPackage?: string; page?: number; limit?: number }): { data: DiagnosisRecord[]; total: number } {
    const { skillPackage, page = 1, limit = 20 } = options;

    let whereClause = '1=1';
    const params: any[] = [];

    if (skillPackage) {
      whereClause += ' AND skill_package = ?';
      params.push(skillPackage);
    }

    const countStmt = this._db.prepare(`SELECT COUNT(*) as count FROM diagnosis WHERE ${whereClause}`);
    const total = (countStmt.get(...params) as { count: number }).count;

    const offset = (page - 1) * limit;
    const dataStmt = this._db.prepare(`
      SELECT * FROM diagnosis WHERE ${whereClause} ORDER BY created_at DESC LIMIT ? OFFSET ?
    `);

    const rows = dataStmt.all(...params, limit, offset) as any[];

    return {
      data: rows.map(row => this.rowToDiagnosis(row)),
      total
    };
  }

  /**
   * 保存诊断关联日志
   */
  saveDiagnosisLog(log: DiagnosisLogRecord): number {
    const stmt = this._db.prepare(`
      INSERT INTO diagnosis_logs (diagnosis_id, log_type, content) VALUES (?, ?, ?)
    `);

    const result = stmt.run(log.diagnosisId, log.logType, log.content);
    return result.lastInsertRowid as number;
  }

  /**
   * 获取诊断关联日志
   */
  getDiagnosisLogs(diagnosisId: number): DiagnosisLogRecord[] {
    const stmt = this._db.prepare('SELECT * FROM diagnosis_logs WHERE diagnosis_id = ?');
    const rows = stmt.all(diagnosisId) as any[];
    return rows.map(row => ({
      id: row.id,
      diagnosisId: row.diagnosis_id,
      logType: row.log_type,
      content: row.content,
      createdAt: row.created_at ? new Date(row.created_at) : undefined
    }));
  }

  private rowToDiagnosis(row: any): DiagnosisRecord {
    return {
      id: row.id,
      exceptionId: row.exception_id,
      skillPackage: row.skill_package,
      diagnosisType: row.diagnosis_type,
      severity: row.severity as Severity,
      title: row.title,
      description: row.description || undefined,
      details: row.details ? JSON.parse(row.details) : undefined,
      suggestion: row.suggestion || undefined,
      createdAt: row.created_at ? new Date(row.created_at) : undefined
    };
  }

  /**
   * 关闭数据库
   */
  close() {
    this._db.close();
  }
}
