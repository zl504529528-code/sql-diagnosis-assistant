import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { DatabaseManager } from '../db/sqlite.js';
import { LogAssociator } from '../associator/LogAssociator.js';
import { ExceptionRecord } from '../parser/LogEntry.js';
import { toCustomRuleMetadata } from '../detector/matchedRule.js';
import { normalizeSQLStage } from '../parser/LogEntry.js';

function enrichMatchedRuleInfo(db: DatabaseManager, exception: ExceptionRecord): ExceptionRecord {
  const enabledRules = db.getEnabledRules();
  const exactRule = exception.matchedRuleName
    ? enabledRules.find(rule => rule.name === exception.matchedRuleName)
    : null;

  if (exactRule) {
    return {
      ...exception,
      sqlStage: normalizeSQLStage(exactRule.sqlStage),
      ...(
        exception.matchedRuleSource && exception.matchedRuleMethod
          ? {}
          : toCustomRuleMetadata(exactRule, 'keyword')
      )
    };
  }

  if (!exception.matchedRuleSource || !exception.matchedRuleName) {
    const keywordRule = db.findBestKeywordRule(exception.errorMessage, enabledRules);
    if (keywordRule) {
      return {
        ...exception,
        sqlStage: normalizeSQLStage(keywordRule.sqlStage),
        ...toCustomRuleMetadata(keywordRule, 'keyword')
      };
    }

    const vectorRule = db.findBestVectorRule(exception.errorMessage, enabledRules);
    if (!vectorRule) {
      return exception;
    }

    return {
      ...exception,
      sqlStage: normalizeSQLStage(vectorRule.sqlStage),
      ...toCustomRuleMetadata(vectorRule, 'vector')
    };
  }

  return exception;
}

export async function setupRoutes(
  fastify: FastifyInstance,
  db: DatabaseManager,
  options?: {
    triggerRescan?: () => Promise<{ scannedEntries: number; newExceptions: number; changedExceptions: number; affectedExceptions: number }>;
    getOverview?: () => { recent24hCount: number; lastRescanAffectedExceptions: number };
  }
) {
  const associator = new LogAssociator();

  // 异常列表
  fastify.get('/api/exceptions', async (request: FastifyRequest<{
    Querystring: {
      type?: string;
      severity?: string;
      search?: string;
      page?: string;
      limit?: string;
      startDate?: string;
      endDate?: string;
    }
  }>, reply: FastifyReply) => {
    const { type, severity, search, page, limit, startDate, endDate } = request.query;

    const result = db.getExceptions({
      type,
      severity,
      search,
      page: page ? parseInt(page) : undefined,
      limit: limit ? parseInt(limit) : undefined,
      startDate: startDate ? new Date(startDate) : undefined,
      endDate: endDate ? new Date(endDate) : undefined
    });

    return reply.send({
      success: true,
      data: result.data.map(item => enrichMatchedRuleInfo(db, item)),
      total: result.total,
      page: page ? parseInt(page) : 1,
      limit: limit ? parseInt(limit) : 20
    });
  });

  // 异常详情
  fastify.get('/api/exceptions/:id', async (request: FastifyRequest<{
    Params: { id: string }
  }>, reply: FastifyReply) => {
    const id = parseInt(request.params.id);
    const exception = db.getExceptionById(id);

    if (!exception) {
      return reply.status(404).send({ success: false, error: 'Exception not found' });
    }

    return reply.send({ success: true, data: enrichMatchedRuleInfo(db, exception) });
  });

  // 异常关联日志
  fastify.get('/api/exceptions/:id/logs', async (request: FastifyRequest<{
    Params: { id: string }
  }>, reply: FastifyReply) => {
    const id = parseInt(request.params.id);
    const logs = db.getAssociatedLogs(id);

    return reply.send({
      success: true,
      data: logs
    });
  });

  // 异常统计
  fastify.get('/api/exceptions/stats', async (request: FastifyRequest<{
    Querystring: {
      startDate?: string;
      endDate?: string;
    }
  }>, reply: FastifyReply) => {
    const { startDate, endDate } = request.query;

    const stats = db.getExceptionStats({
      startDate: startDate ? new Date(startDate) : undefined,
      endDate: endDate ? new Date(endDate) : undefined
    });

    return reply.send({ success: true, data: stats });
  });

  // 概览统计
  fastify.get('/api/overview', async (request: FastifyRequest, reply: FastifyReply) => {
    if (!options?.getOverview) {
      const overview = db.getOverviewStats();
      return reply.send({
        success: true,
        data: {
          ...overview,
          lastRescanAffectedExceptions: 0
        }
      });
    }

    return reply.send({
      success: true,
      data: options.getOverview()
    });
  });

  // 手动触发扫描
  fastify.post('/api/scan', async (request: FastifyRequest, reply: FastifyReply) => {
    if (!options?.triggerRescan) {
      return reply.status(501).send({ success: false, error: 'Scan trigger not configured' });
    }

    try {
      const result = await options.triggerRescan();
      return reply.send({
        success: true,
        message: 'Scan triggered',
        data: result
      });
    } catch (error) {
      return reply.status(409).send({
        success: false,
        error: (error as Error).message
      });
    }
  });

  // 健康检查
  fastify.get('/api/health', async (request: FastifyRequest, reply: FastifyReply) => {
    return reply.send({ status: 'ok', timestamp: new Date().toISOString() });
  });
}
