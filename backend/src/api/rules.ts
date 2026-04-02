import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { DatabaseManager, RuleRecord } from '../db/sqlite.js';
import { SQL_STAGES, ExceptionType, normalizeSQLStage } from '../parser/LogEntry.js';

export const SUPPORTED_RULE_EXCEPTION_TYPES: ExceptionType[] = [
  'SYNTAX_ERROR',
  'SEMANTIC_ERROR', 'PERMISSION_DENIED', 'TYPE_ERROR',
  'LOGICAL_PLAN_ERROR',
  'PHYSICAL_PLAN_ERROR', 'RESOURCE_LIMIT',
  'EXECUTION_ERROR', 'LOCK_TIMEOUT', 'DEADLOCK', 'MEMORY_EXCEEDED', 'TASK_TIMEOUT', 'MR_JOB_ERROR',
  'DATA_ACCESS_ERROR', 'IO_ERROR', 'TYPE_MISMATCH',
  'RESULT_ERROR',
  'UNKNOWN'
];

function isSupportedRuleExceptionType(type: string): type is ExceptionType {
  return SUPPORTED_RULE_EXCEPTION_TYPES.includes(type as ExceptionType);
}

function normalizeRuleText(value: string): string {
  return value.trim();
}

function getRuleIdentityKey(rule: Pick<RuleRecord, 'name' | 'exceptionType' | 'sqlStage' | 'severity' | 'title' | 'rootCause' | 'diagnosisAdvice'>): string {
  return JSON.stringify({
    name: normalizeRuleText(rule.name),
    exceptionType: rule.exceptionType,
    sqlStage: normalizeSQLStage(rule.sqlStage),
    severity: rule.severity,
    title: normalizeRuleText(rule.title),
    rootCause: normalizeRuleText(rule.rootCause),
    diagnosisAdvice: normalizeRuleText(rule.diagnosisAdvice)
  });
}

export async function setupRulesRoutes(fastify: FastifyInstance, db: DatabaseManager) {

  // 获取所有规则
  fastify.get('/api/rules', async (request: FastifyRequest, reply: FastifyReply) => {
    const rules = db.getAllRules();
    return reply.send({
      success: true,
      data: rules
    });
  });

  // 获取启用的规则
  fastify.get('/api/rules/enabled', async (request: FastifyRequest, reply: FastifyReply) => {
    const rules = db.getEnabledRules();
    return reply.send({
      success: true,
      data: rules
    });
  });

  // 获取规则详情
  fastify.get('/api/rules/:id', async (request: FastifyRequest<{
    Params: { id: string }
  }>, reply: FastifyReply) => {
    const id = parseInt(request.params.id);
    const rule = db.getRuleById(id);

    if (!rule) {
      return reply.status(404).send({ success: false, error: 'Rule not found' });
    }

    return reply.send({ success: true, data: rule });
  });

  // 创建规则
  fastify.post('/api/rules', async (request: FastifyRequest<{
    Body: {
      name: string;
      exceptionType: ExceptionType;
      sqlStage: string;
      severity: 'HIGH' | 'MEDIUM' | 'LOW';
      title: string;
      rootCause: string;
      diagnosisAdvice: string;
      enabled?: boolean;
      priority?: number;
      suggestion?: string;
    }
  }>, reply: FastifyReply) => {
    const { name, exceptionType, sqlStage, severity, title, enabled = true, priority = 0 } = request.body;
    const rootCause = request.body.rootCause ?? request.body.suggestion;
    const diagnosisAdvice = request.body.diagnosisAdvice ?? request.body.suggestion;
    const normalizedStage = normalizeSQLStage(sqlStage);

    if (!name || !exceptionType || !sqlStage || !severity || !title || !rootCause || !diagnosisAdvice) {
      return reply.status(400).send({ success: false, error: 'Missing required fields' });
    }
    if (!isSupportedRuleExceptionType(exceptionType)) {
      return reply.status(400).send({ success: false, error: `Unsupported exceptionType: ${exceptionType}` });
    }
    if (normalizedStage === 'UNKNOWN' && sqlStage !== 'UNKNOWN') {
      return reply.status(400).send({ success: false, error: `Invalid sqlStage: ${sqlStage}` });
    }

    const rule: RuleRecord = {
      name,
      exceptionType,
      sqlStage: normalizedStage,
      severity,
      title,
      rootCause,
      diagnosisAdvice,
      enabled,
      priority
    };

    const id = db.saveRule(rule);
    const savedRule = db.getRuleById(id);

    return reply.send({ success: true, data: savedRule });
  });

  // 更新规则
  fastify.put('/api/rules/:id', async (request: FastifyRequest<{
    Params: { id: string };
    Body: Partial<RuleRecord>
  }>, reply: FastifyReply) => {
    const id = parseInt(request.params.id);
    const updates = request.body;
    if (updates.exceptionType !== undefined && !isSupportedRuleExceptionType(updates.exceptionType)) {
      return reply.status(400).send({ success: false, error: `Unsupported exceptionType: ${updates.exceptionType}` });
    }
    if (updates.sqlStage !== undefined) {
      const normalizedStage = normalizeSQLStage(updates.sqlStage);
      if (normalizedStage === 'UNKNOWN' && updates.sqlStage !== 'UNKNOWN') {
        return reply.status(400).send({ success: false, error: `Invalid sqlStage: ${updates.sqlStage}` });
      }
      updates.sqlStage = normalizedStage;
    }

    const success = db.updateRule(id, updates);

    if (!success) {
      return reply.status(404).send({ success: false, error: 'Rule not found' });
    }

    const updatedRule = db.getRuleById(id);
    return reply.send({ success: true, data: updatedRule });
  });

  // 删除规则
  fastify.delete('/api/rules/:id', async (request: FastifyRequest<{
    Params: { id: string }
  }>, reply: FastifyReply) => {
    const id = parseInt(request.params.id);
    const success = db.deleteRule(id);

    if (!success) {
      return reply.status(404).send({ success: false, error: 'Rule not found' });
    }

    return reply.send({ success: true, message: 'Rule deleted' });
  });

  // 更新规则优先级
  fastify.post('/api/rules/reorder', async (request: FastifyRequest<{
    Body: { priorities: { id: number; priority: number }[] }
  }>, reply: FastifyReply) => {
    const { priorities } = request.body;

    if (!Array.isArray(priorities)) {
      return reply.status(400).send({ success: false, error: 'priorities must be an array' });
    }

    db.updateRulePriorities(priorities);
    return reply.send({ success: true, message: 'Priorities updated' });
  });

  // 获取所有 SQL 阶段
  fastify.get('/api/rules/stages', async (request: FastifyRequest, reply: FastifyReply) => {
    const stages = SQL_STAGES.map(s => ({
      value: s.stage,
      label: s.stageNameCn,
      order: s.order
    }));
    return reply.send({ success: true, data: stages });
  });

  // 获取所有异常类型
  fastify.get('/api/rules/types', async (request: FastifyRequest, reply: FastifyReply) => {
    const types = SUPPORTED_RULE_EXCEPTION_TYPES.map(t => ({
      value: t,
      label: t.replace(/_/g, ' ')
    }));
    return reply.send({ success: true, data: types });
  });

  // 批量导入规则
  fastify.post('/api/rules/import', async (request: FastifyRequest<{
    Body: { rules: Partial<RuleRecord>[] }
  }>, reply: FastifyReply) => {
    const { rules } = request.body;

    if (!Array.isArray(rules)) {
      return reply.status(400).send({ success: false, error: 'rules must be an array' });
    }

    const imported: number[] = [];
    let skipped = 0;
    const errors: string[] = [];
    const existingRuleKeys = new Set(
      db.getAllRules().map(rule => getRuleIdentityKey(rule))
    );
    const importedRuleKeys = new Set<string>();

    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      try {
        const fallbackSuggestion = (r as Partial<RuleRecord> & { suggestion?: string }).suggestion;
        const rootCause = r.rootCause ?? fallbackSuggestion;
        const diagnosisAdvice = r.diagnosisAdvice ?? fallbackSuggestion;

        if (!r.exceptionType || !isSupportedRuleExceptionType(r.exceptionType)) {
          errors.push(`Rule ${i}: Unsupported exceptionType: ${r.exceptionType}`);
          continue;
        }

        if (!r.name || !r.sqlStage || !r.severity || !r.title || !rootCause || !diagnosisAdvice) {
          errors.push(`Rule ${i}: Missing required fields`);
          continue;
        }

        const normalizedStage = normalizeSQLStage(r.sqlStage);
        if (normalizedStage === 'UNKNOWN' && r.sqlStage !== 'UNKNOWN') {
          errors.push(`Rule ${i}: Invalid sqlStage: ${r.sqlStage}`);
          continue;
        }

        const ruleToSave: RuleRecord = {
          name: normalizeRuleText(r.name),
          exceptionType: r.exceptionType,
          sqlStage: normalizedStage,
          severity: r.severity,
          title: normalizeRuleText(r.title),
          rootCause: normalizeRuleText(rootCause),
          diagnosisAdvice: normalizeRuleText(diagnosisAdvice),
          enabled: r.enabled ?? true,
          priority: r.priority ?? 0
        };

        const ruleKey = getRuleIdentityKey(ruleToSave);
        if (existingRuleKeys.has(ruleKey) || importedRuleKeys.has(ruleKey)) {
          skipped += 1;
          continue;
        }

        const id = db.saveRule(ruleToSave);
        imported.push(id);
        importedRuleKeys.add(ruleKey);
        existingRuleKeys.add(ruleKey);
      } catch (e) {
        errors.push(`Rule ${i}: ${(e as Error).message}`);
      }
    }

    return reply.send({
      success: true,
      data: { imported: imported.length, skipped, errors }
    });
  });

  // 导出规则
  fastify.get('/api/rules/export', async (request: FastifyRequest, reply: FastifyReply) => {
    const rules = db.getAllRules();
    return reply.send({
      success: true,
      data: rules
    });
  });
}
