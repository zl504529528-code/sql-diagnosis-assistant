import { ExceptionType, Severity, SQLStage } from '../parser/LogEntry.js';

export interface DetectionRule {
  name: string;
  type: ExceptionType;
  stage: SQLStage;  // 对应的 SQL 生命周期阶段
  patterns: RegExp[];
  severity: Severity;
  title: string;
  suggestion: string;
}

export const DETECTION_RULES: DetectionRule[] = [
  // ==================== PARSE 阶段 ====================
  {
    name: 'builtin-syntax-error',
    type: 'SYNTAX_ERROR',
    stage: 'PARSE',
    patterns: [
      /syntax error at position \d+/i,
      /syntax error near/i,
      /SQLError.*syntax error/i,
      /ParseException.*syntax/i,
      /FAILED: ParseException/i,
      /cannot recognize input/i,
    ],
    severity: 'HIGH',
    title: 'SQL 语法错误',
    suggestion: '检查 SQL 语法，确认关键字拼写正确，括号、引号是否匹配。'
  },

  // ==================== SEMANTIC_ANALYSIS 阶段 ====================
  {
    name: 'builtin-semantic-table-or-column-not-found',
    type: 'SEMANTIC_ERROR',
    stage: 'SEMANTIC_ANALYSIS',
    patterns: [
      /Table.*not found/i,
      /NoSuchTableException/i,
      /Table.*doesn't exist/i,
      /Table.*does not exist/i,
      /Column.*not found/i,
      /Unknown column/i,
      /Invalid column reference/i,
      /Unknown table/i,
      /Table or view not found/i,
      /SemanticException.*/i,
      /FAILED: SemanticException/i,
      /No fields defined/i,
    ],
    severity: 'HIGH',
    title: '语义错误（表/字段不存在）',
    suggestion: '检查表名、字段名拼写是否正确，确认是否在正确的数据库中。'
  },
  {
    name: 'builtin-permission-denied',
    type: 'PERMISSION_DENIED',
    stage: 'SEMANTIC_ANALYSIS',
    patterns: [
      /Permission denied/i,
      /AccessControlException/i,
      /Unauthorized.*access/i,
      /permission.*denied/i,
      /tables.*not allowed to.*query/i,
    ],
    severity: 'HIGH',
    title: '权限不足',
    suggestion: '检查当前用户是否有访问表/数据库的权限。'
  },
  {
    name: 'builtin-type-error',
    type: 'TYPE_ERROR',
    stage: 'SEMANTIC_ANALYSIS',
    patterns: [
      /type mismatch.*expected.*got/i,
      /cannot resolve.*type/i,
      /Invalid type.*for column/i,
    ],
    severity: 'MEDIUM',
    title: '类型错误',
    suggestion: '检查字段类型定义是否正确，必要时进行类型转换。'
  },

  // ==================== LOGICAL_PLAN 阶段 ====================
  {
    name: 'builtin-logical-plan-error',
    type: 'LOGICAL_PLAN_ERROR',
    stage: 'LOGICAL_PLAN',
    patterns: [
      /Logical Plan.*failed/i,
      /Operator.*error/i,
      /Invalid.*operator/i,
      /Plan generation failed/i,
      /Failed to generate logical plan/i,
    ],
    severity: 'HIGH',
    title: '逻辑计划生成错误',
    suggestion: '检查查询逻辑，确认操作符使用是否正确。'
  },

  // ==================== PHYSICAL_PLAN 阶段 ====================
  {
    name: 'builtin-physical-plan-error',
    type: 'PHYSICAL_PLAN_ERROR',
    stage: 'PHYSICAL_PLAN',
    patterns: [
      /Physical Plan.*failed/i,
      /Failed to generate.*plan/i,
      /Query plan.*error/i,
      /Tez.*plan.*failed/i,
      /Spark.*plan.*failed/i,
      /MapReduce.*plan.*failed/i,
    ],
    severity: 'HIGH',
    title: '物理计划生成错误',
    suggestion: '无法生成执行计划，请检查查询复杂度或系统资源。'
  },
  {
    name: 'builtin-resource-limit',
    type: 'RESOURCE_LIMIT',
    stage: 'PHYSICAL_PLAN',
    patterns: [
      /Resource.*limit.*exceeded/i,
      /Total memory.*exceeds/i,
      /Exceeded.*memory limit/i,
      /Container.*exceeded.*resource/i,
    ],
    severity: 'HIGH',
    title: '资源限制',
    suggestion: '查询需要的资源超过限制，考虑优化查询或增加集群资源。'
  },

  // ==================== EXECUTION 阶段 ====================
  {
    name: 'builtin-execution-error',
    type: 'EXECUTION_ERROR',
    stage: 'EXECUTION',
    patterns: [
      /Execution.*failed/i,
      /Task.*failed/i,
      /FAILED: ExecutionException/i,
      /Error running.*task/i,
      /Job.*failed/i,
      /Attempt.*failed/i,
    ],
    severity: 'HIGH',
    title: '执行错误',
    suggestion: '任务执行失败，检查是否有数据问题或资源不足。'
  },
  {
    name: 'builtin-lock-timeout',
    type: 'LOCK_TIMEOUT',
    stage: 'EXECUTION',
    patterns: [
      /Lock wait timeout/i,
      /Lock acquisition timeout/i,
      /Could not acquire.*lock/i,
      /Lock.*timeout/i,
    ],
    severity: 'MEDIUM',
    title: '锁等待超时',
    suggestion: '事务等待锁超时，检查是否有其他事务持有锁。'
  },
  {
    name: 'builtin-deadlock',
    type: 'DEADLOCK',
    stage: 'EXECUTION',
    patterns: [
      /Deadlock/i,
      /Deadlock found/i,
      /Potential deadlock detected/i,
    ],
    severity: 'HIGH',
    title: '死锁',
    suggestion: '检测到死锁，尝试调整事务执行顺序或添加重试机制。'
  },
  {
    name: 'builtin-memory-exceeded',
    type: 'MEMORY_EXCEEDED',
    stage: 'EXECUTION',
    patterns: [
      /OutOfMemory/i,
      /Java heap space/i,
      /GC overhead limit exceeded/i,
      /内存不足/i,
      /heap space.*exceeded/i,
    ],
    severity: 'HIGH',
    title: '内存不足',
    suggestion: '查询内存使用超限，减少查询数据量或增加节点内存。'
  },
  {
    name: 'builtin-task-timeout',
    type: 'TASK_TIMEOUT',
    stage: 'EXECUTION',
    patterns: [
      /timeout.*exceeded/i,
      /Task.*timeout/i,
      /Query execution timeout/i,
      /Execution timeout/i,
    ],
    severity: 'MEDIUM',
    title: '任务超时',
    suggestion: '任务执行超时，考虑优化查询或增加超时时间。'
  },
  {
    name: 'builtin-mr-job-error',
    type: 'MR_JOB_ERROR',
    stage: 'EXECUTION',
    patterns: [
      /MapReduce.*error/i,
      /MRJob.*failed/i,
      /org\.apache\.hadoop\.mapred\./i,
    ],
    severity: 'HIGH',
    title: 'MapReduce 执行错误',
    suggestion: 'MapReduce 任务执行失败，查看详细日志定位问题。'
  },

  // ==================== DATA_ACCESS 阶段 ====================
  {
    name: 'builtin-data-access-error',
    type: 'DATA_ACCESS_ERROR',
    stage: 'DATA_SUBMIT',
    patterns: [
      /Data scan.*error/i,
      /Scan.*failed/i,
      /File not found/i,
      /Input path.*does not exist/i,
    ],
    severity: 'HIGH',
    title: '数据访问错误',
    suggestion: '无法访问数据文件，检查文件是否存在或路径是否正确。'
  },
  {
    name: 'builtin-io-error',
    type: 'IO_ERROR',
    stage: 'DATA_SUBMIT',
    patterns: [
      /IOException/i,
      /Input.*error/i,
      /Read.*error/i,
      /Network.*IO.*error/i,
      /Connection.*reset/i,
    ],
    severity: 'HIGH',
    title: 'IO 错误',
    suggestion: '数据读写发生 IO 错误，检查网络和存储是否正常。'
  },
  {
    name: 'builtin-type-mismatch',
    type: 'TYPE_MISMATCH',
    stage: 'DATA_SUBMIT',
    patterns: [
      /type mismatch/i,
      /cannot cast/i,
      /cannot convert/i,
      /Invalid type conversion/i,
      /Type.*error/i,
    ],
    severity: 'MEDIUM',
    title: '类型不匹配',
    suggestion: '数据类型不匹配，检查字段类型，必要时进行类型转换。'
  },

  // ==================== RESULT_FETCH 阶段 ====================
  {
    name: 'builtin-result-error',
    type: 'RESULT_ERROR',
    stage: 'DATA_SUBMIT',
    patterns: [
      /Result.*error/i,
      /Fetch.*failed/i,
      /Output.*error/i,
      /Write.*failed/i,
    ],
    severity: 'MEDIUM',
    title: '结果返回错误',
    suggestion: '返回查询结果时发生错误，请重试或检查客户端连接。'
  },
];

/**
 * 根据错误信息匹配异常类型
 */
export function matchExceptionType(errorMessage: string): DetectionRule | null {
  for (const rule of DETECTION_RULES) {
    for (const pattern of rule.patterns) {
      if (pattern.test(errorMessage)) {
        return rule;
      }
    }
  }
  return null;
}
