import Fastify from 'fastify';
import cors from '@fastify/cors';
import { mkdirSync, existsSync } from 'fs';
import { DatabaseManager } from './db/sqlite.js';
import { setupRoutes } from './api/routes.js';
import { setupRulesRoutes } from './api/rules.js';
import { WatchConfig, FileWatcher } from './watcher/FileWatcher.js';
import { ExceptionDetector } from './detector/ExceptionDetector.js';
import { LogAssociator } from './associator/LogAssociator.js';
import { ExceptionRecord, SQLLogEntry } from './parser/LogEntry.js';

// 配置
const CONFIG: WatchConfig = {
  scanIntervalMs: 30000, // 30秒扫描一次
  offsetFile: './data/scan_offsets.json',
  nodes: [
    {
      name: 'sql-exec-csv',
      type: 'server',
      logPath: '/root/zlong',
      filePattern: 'sql-exec.csv',
      logType: 'sql_csv'
    },
    {
      name: 'sql-exec-failed-csv',
      type: 'server',
      logPath: '/root/zlong',
      filePattern: 'sql-exec-failed.csv',
      logType: 'sql_csv'
    }
  ]
};

async function main() {
  // 确保数据目录存在
  if (!existsSync('./data')) {
    mkdirSync('./data', { recursive: true });
  }

  // 初始化数据库
  const db = new DatabaseManager('./data/diagnosis.db');
  console.log('Database initialized');

  // 初始化服务
  const fastify = Fastify({ logger: true });
  await fastify.register(cors, { origin: true });

  // 初始化文件监控
  const watcher = new FileWatcher(CONFIG, db.db);
  const detector = new ExceptionDetector(db);
  const associator = new LogAssociator();

  // 存储所有解析的日志（用于关联）
  const allLogs: SQLLogEntry[] = [];
  let scanInProgress = false;
  let lastRescanAffectedExceptions = 0;

  // 定期扫描任务
  async function scanTask(options?: { fullRescan?: boolean }) {
    if (scanInProgress) {
      throw new Error('扫描正在进行中，请稍后再试');
    }

    scanInProgress = true;

    try {
      const previousExceptions = options?.fullRescan ? db.listAllExceptions() : [];

      if (options?.fullRescan) {
        watcher.resetOffsets();
        allLogs.length = 0;
      }

      console.log('Starting scan...');
      const entries = await watcher.scan();
      const enabledRules = db.getEnabledRules();
      let importedExceptions = 0;
      const pendingExceptions: Array<{
        exception: ExceptionRecord;
        serverLogs: SQLLogEntry[];
        executorLogs: SQLLogEntry[];
      }> = [];
      const seenExceptionKeys = new Set<string>();

      console.log(`Found ${entries.length} new log entries`);

      for (const entry of entries) {
        // 检测异常
        const exception = detector.detectException(entry, enabledRules);

        // 添加到全局日志列表
        allLogs.push(entry);

        if (exception) {
          const exceptionKey = [
            exception.queryId || '',
            exception.sessionHandle || '',
            exception.exceptionType,
            exception.createdAt.toISOString(),
          ].join('|');

          if (seenExceptionKeys.has(exceptionKey)) {
            continue;
          }

          // 增量扫描时保留原有去重行为
          if (!options?.fullRescan && db.existsException(exception.queryId || '', exception.exceptionType, exception.createdAt)) {
            console.log(`Exception already exists: ${exception.queryId} ${exception.exceptionType}`);
            continue;
          }

          seenExceptionKeys.add(exceptionKey);

          const { serverLogs, executorLogs } = associator.associate(
            entry.queryId || '',
            allLogs
          );

          if (options?.fullRescan) {
            pendingExceptions.push({ exception, serverLogs, executorLogs });
          } else {
            const exceptionId = db.saveException(exception);
            importedExceptions += 1;

            const serverAssociated = associator.toAssociatedLogs(serverLogs, exceptionId, 'server');
            const executorAssociated = associator.toAssociatedLogs(executorLogs, exceptionId, 'executor');

            db.saveAssociatedLogs([...serverAssociated, ...executorAssociated]);
          }

          console.log(`Detected exception: ${exception.exceptionType} for query ${entry.queryId}`);
        }

        // 限制内存中的日志数量
        if (allLogs.length > 100000) {
          allLogs.splice(0, 50000);
        }
      }

      if (options?.fullRescan) {
        const rescanDiff = db.diffExceptions(previousExceptions, pendingExceptions.map(item => item.exception));
        db.replaceExceptionData(
          pendingExceptions.map(item => ({
            exception: item.exception,
            associatedLogs: [
              ...associator.toAssociatedLogs(item.serverLogs, 0, 'server'),
              ...associator.toAssociatedLogs(item.executorLogs, 0, 'executor'),
            ],
          }))
        );

        lastRescanAffectedExceptions = rescanDiff.affectedExceptions;

        return {
          scannedEntries: entries.length,
          newExceptions: rescanDiff.newExceptions,
          changedExceptions: rescanDiff.changedExceptions,
          affectedExceptions: rescanDiff.affectedExceptions
        };
      }

      return {
        scannedEntries: entries.length,
        newExceptions: importedExceptions,
        changedExceptions: 0,
        affectedExceptions: importedExceptions
      };
    } catch (e) {
      console.error('Scan error:', e);
      throw e;
    } finally {
      scanInProgress = false;
    }
  }

  const triggerRescan = async () => scanTask({ fullRescan: true });
  const getOverview = () => ({
    ...db.getOverviewStats(),
    lastRescanAffectedExceptions
  });

  // 设置路由
  await setupRoutes(fastify, db, { triggerRescan, getOverview });
  await setupRulesRoutes(fastify, db);

  // 启动定期扫描
  const scanInterval = setInterval(() => {
    void scanTask().catch((e) => {
      console.error('Scheduled scan failed:', e);
    });
  }, CONFIG.scanIntervalMs);

  // 启动服务器
  try {
    await fastify.listen(3000, '0.0.0.0');
    console.log('Server listening on http://localhost:3000');
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }

  // 初始扫描改为异步执行，避免大日志阻塞服务启动
  void scanTask().catch((e) => {
    console.error('Initial scan failed:', e);
  });

  // 优雅关闭
  const shutdown = async () => {
    console.log('Shutting down...');
    clearInterval(scanInterval);
    await fastify.close();
    db.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch(console.error);
