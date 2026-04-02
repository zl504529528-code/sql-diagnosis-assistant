// SQL 执行阶段 (Hive SQL 生命周期)
export type SQLStage =
  | 'PARSE'                 // 1. 语法解析 - SQL 解析成 AST (Abstract Syntax Tree)
  | 'SEMANTIC_ANALYSIS'     // 2. 语义分析 - 类型检查、表/列解析、权限校验
  | 'LOGICAL_PLAN'          // 3. 逻辑计划 - 生成逻辑操作符树 (Operator Tree)
  | 'PHYSICAL_PLAN'         // 4. 物理计划 - 生成 MapReduce/Tez/Spark 任务
  | 'EXECUTION'             // 5. 执行阶段 - Execution Engine 运行 DAG 中的 stages/tasks
  | 'DATA_SUBMIT'           // 6. 数据提交 - 数据访问、结果返回与落盘/回传
  | 'UNKNOWN';              // 未知阶段

// 异常类型（按 Hive SQL 生命周期阶段分类）
export type ExceptionType =
  // SUBMISSION 阶段
  | 'SUBMISSION_ERROR'            // 查询提交错误
  | 'QUEUE_FULL'                 // 队列满

  // CONNECTION 阶段
  | 'CONNECTION_ERROR'           // 连接错误
  | 'AUTH_ERROR'                 // 认证错误
  | 'SESSION_ERROR'              // 会话错误

  // PARSE 阶段
  | 'SYNTAX_ERROR'               // 语法错误

  // SEMANTIC_ANALYSIS 阶段
  | 'SEMANTIC_ERROR'             // 语义错误（表不存在、字段不存在）
  | 'PERMISSION_DENIED'          // 权限不足
  | 'TYPE_ERROR'                 // 类型错误

  // LOGICAL_PLAN 阶段
  | 'LOGICAL_PLAN_ERROR'         // 逻辑计划生成错误

  // LOGICAL_OPT 阶段
  | 'LOGICAL_OPT_SKIP'           // 逻辑优化跳过
  | 'LOGICAL_OPT_ERROR'          // 逻辑优化错误

  // PHYSICAL_PLAN 阶段
  | 'PHYSICAL_PLAN_ERROR'        // 物理计划错误
  | 'RESOURCE_LIMIT'             // 资源限制

  // PHYSICAL_OPT 阶段
  | 'PHYSICAL_OPT_SKIP'          // 物理优化跳过
  | 'PHYSICAL_OPT_ERROR'         // 物理优化错误

  // EXECUTION 阶段
  | 'EXECUTION_ERROR'            // 执行错误
  | 'LOCK_TIMEOUT'               // 锁等待超时
  | 'DEADLOCK'                   // 死锁
  | 'MEMORY_EXCEEDED'            // 内存超限
  | 'TASK_TIMEOUT'               // 任务超时
  | 'MR_JOB_ERROR'               // MapReduce 任务错误

  // DATA_ACCESS 阶段
  | 'DATA_ACCESS_ERROR'          // 数据访问错误
  | 'IO_ERROR'                   // IO 错误
  | 'TYPE_MISMATCH'              // 类型不匹配

  // RESULT_FETCH 阶段
  | 'RESULT_ERROR'               // 结果返回错误

  // 优化阶段
  | 'OPTIMIZATION_SKIP'          // 优化跳过
  | 'OPTIMIZATION_WARN'          // 优化警告

  // UNKNOWN
  | 'UNKNOWN';                   // 未知

// 严重程度
export type Severity = 'HIGH' | 'MEDIUM' | 'LOW';

// 解析后的日志条目
export interface ParsedLogEntry {
  timestamp: Date;
  level: 'ERROR' | 'WARN' | 'INFO' | 'DEBUG';
  logger: string;
  thread: string;
  message: string;
  raw: string;
}

// SQL 日志条目（包含 SQL 相关信息）
export interface SQLLogEntry extends ParsedLogEntry {
  queryId?: string;
  sessionHandle?: string;
  sqlText?: string;
  executionStatus?: string;
  durationMs?: number;
  startTime?: Date;
  endTime?: Date;
  sourceNode?: string;
}

// 异常记录
export interface ExceptionRecord {
  id?: number;
  queryId?: string;
  sessionHandle?: string;
  sqlText?: string;
  executionStatus?: string;
  durationMs?: number;
  startTime?: Date;
  endTime?: Date;
  exceptionType: ExceptionType;
  sqlStage: SQLStage;
  errorMessage: string;
  severity: Severity;
  rootCause: string;
  diagnosisAdvice: string;
  matchedRuleSource?: 'custom' | 'builtin' | 'fallback';
  matchedRuleMethod?: 'regex' | 'keyword' | 'vector' | 'builtin_regex' | 'status_fallback' | 'unknown_fallback';
  matchedRuleName?: string;
  matchedRuleTitle?: string;
  createdAt: Date;
  sourceFile?: string;
  sourceNode?: string;
}

// 关联日志
export interface AssociatedLog {
  id?: number;
  exceptionId: number;
  timestamp: Date;
  level: string;
  logger: string;
  message: string;
  thread: string;
  source: 'server' | 'executor';
}

// 异常统计
export interface ExceptionStats {
  exception_type: string;
  count: number;
  severity: Severity;
}

// 阶段信息
export interface StageInfo {
  stage: SQLStage;
  stageName: string;
  stageNameCn: string;
  order: number;  // 用于排序
}

// SQL 阶段配置
export const SQL_STAGES: StageInfo[] = [
  { stage: 'PARSE', stageName: 'PARSE', stageNameCn: '语法解析', order: 1 },
  { stage: 'SEMANTIC_ANALYSIS', stageName: 'SEMANTIC_ANALYSIS', stageNameCn: '语义分析', order: 2 },
  { stage: 'LOGICAL_PLAN', stageName: 'LOGICAL_PLAN', stageNameCn: '逻辑计划', order: 3 },
  { stage: 'PHYSICAL_PLAN', stageName: 'PHYSICAL_PLAN', stageNameCn: '物理计划', order: 4 },
  { stage: 'EXECUTION', stageName: 'EXECUTION', stageNameCn: '执行', order: 5 },
  { stage: 'DATA_SUBMIT', stageName: 'DATA_SUBMIT', stageNameCn: '数据提交', order: 6 },
  { stage: 'UNKNOWN', stageName: 'UNKNOWN', stageNameCn: '未知', order: 99 },
];

const LEGACY_STAGE_MAPPINGS: Record<string, SQLStage> = {
  SUBMISSION: 'PARSE',
  CONNECTION: 'PARSE',
  LOGICAL_OPT: 'LOGICAL_PLAN',
  PHYSICAL_OPT: 'PHYSICAL_PLAN',
  DATA_ACCESS: 'DATA_SUBMIT',
  RESULT_FETCH: 'DATA_SUBMIT',
};

export function normalizeSQLStage(stage?: string | null): SQLStage {
  if (!stage) {
    return 'UNKNOWN';
  }

  const normalized = stage.toUpperCase();
  const migrated = LEGACY_STAGE_MAPPINGS[normalized];

  if (migrated) {
    return migrated;
  }

  return SQL_STAGES.some(info => info.stage === normalized)
    ? normalized as SQLStage
    : 'UNKNOWN';
}

export function getStageFromExecutionStatus(status?: string | null): SQLStage | null {
  if (!status) {
    return null;
  }

  switch (status.toUpperCase()) {
    case 'SUCCESS':
      return 'DATA_SUBMIT';
    case 'RUNNING':
    case 'FAILED':
    case 'ERROR':
    case 'CANCELLED':
    case 'KILLED':
    case 'TIMEOUT':
      return 'EXECUTION';
    default:
      return null;
  }
}

export function resolveSQLStage(stage?: string | null, executionStatus?: string | null): SQLStage {
  const statusStage = getStageFromExecutionStatus(executionStatus);
  const normalizedStage = normalizeSQLStage(stage);

  if (statusStage) {
    return statusStage;
  }

  if (normalizedStage !== 'UNKNOWN') {
    return normalizedStage;
  }

  return 'UNKNOWN';
}

// 获取阶段中文名
export function getStageNameCn(stage: SQLStage): string {
  const info = SQL_STAGES.find(s => s.stage === normalizeSQLStage(stage));
  return info?.stageNameCn || '未知';
}

// 获取阶段顺序
export function getStageOrder(stage: SQLStage): number {
  const info = SQL_STAGES.find(s => s.stage === normalizeSQLStage(stage));
  return info?.order || 99;
}
