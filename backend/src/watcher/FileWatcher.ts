import { glob } from 'glob';
import { readFileSync, statSync, existsSync, writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { SQLLogEntry } from '../parser/LogEntry.js';
import { LogParser, MultiLineLogAggregator } from '../parser/LogParser.js';
import { QtraceParser, JmapParser, JstackParser, JstatParser, LinuxMetricsParser } from '../parser/SpecializedParsers.js';
import { QtraceEntry, JmapEntry, JstackEntry, JstatEntry, LinuxMetrics } from '../skills/SkillPackage.js';
import Database from 'better-sqlite3';

// 日志类型
export type LogType = 'sql' | 'sql_csv' | 'qtrace' | 'jmap' | 'jstack' | 'jstat' | 'linux';

export interface WatchConfig {
  nodes: {
    name: string;
    type: 'server' | 'executor';
    logPath: string;
    filePattern: string;
    logType: LogType;  // 日志类型
  }[];
  scanIntervalMs: number;
  offsetFile: string;
}

// 存储解析后的专用日志条目
interface SpecializedEntry {
  queryId?: string;
  timestamp: Date;
  sourceNode: string;
  qtrace?: QtraceEntry;
  jmap?: JmapEntry;
  jstack?: JstackEntry;
  jstat?: JstatEntry;
  linux?: LinuxMetrics;
}

interface CSVRow {
  [key: string]: string;
}

export class FileWatcher {
  private config: WatchConfig;
  private offsets: Map<string, number> = new Map();
  private aggregator = new MultiLineLogAggregator();
  private parser = new LogParser();

  // 专用日志解析器
  private qtraceParser = new QtraceParser();
  private jmapParser = new JmapParser();
  private jstackParser = new JstackParser();
  private jstatParser = new JstatParser();
  private linuxParser = new LinuxMetricsParser();

  // 存储解析后的专用日志（用于关联）
  private specializedEntries: SpecializedEntry[] = [];

  private db: Database.Database;

  constructor(config: WatchConfig, db: Database.Database) {
    this.config = config;
    this.db = db;
    this.loadOffsets();
  }

  private loadOffsets() {
    try {
      if (existsSync(this.config.offsetFile)) {
        const data = JSON.parse(readFileSync(this.config.offsetFile, 'utf-8'));
        this.offsets = new Map(Object.entries(data));
      }
    } catch (e) {
      console.warn('Failed to load offsets, starting fresh');
    }
  }

  private saveOffsets() {
    const data = Object.fromEntries(this.offsets);
    const dir = dirname(this.config.offsetFile);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(this.config.offsetFile, JSON.stringify(data));
  }

  /**
   * 重置扫描偏移量，供全量重扫使用
   */
  resetOffsets() {
    this.offsets.clear();
    this.saveOffsets();
  }

  /**
   * 扫描所有配置的日志目录
   */
  async scan(): Promise<SQLLogEntry[]> {
    const allEntries: SQLLogEntry[] = [];

    for (const node of this.config.nodes) {
      try {
        if (node.logType === 'sql' || node.logType === 'sql_csv') {
          const entries = await this.scanNode(node);
          allEntries.push(...entries);
        } else {
          // 扫描专用日志（qtrace, jmap, jstack, etc.）
          await this.scanSpecializedLog(node);
        }
      } catch (e) {
        console.error(`Error scanning node ${node.name}:`, e);
      }
    }

    // 保存扫描位置
    this.saveOffsets();

    return allEntries;
  }

  private async scanNode(node: WatchConfig['nodes'][0]): Promise<SQLLogEntry[]> {
    const pattern = join(node.logPath, node.filePattern);
    const files = await glob(pattern);

    const entries: SQLLogEntry[] = [];

    for (const file of files) {
      try {
        const fileEntries = node.logType === 'sql_csv'
          ? this.scanCsvFile(file, node)
          : await this.scanFile(file, node);
        entries.push(...fileEntries);
      } catch (e) {
        console.error(`Error scanning file ${file}:`, e);
      }
    }

    return entries;
  }

  private scanCsvFile(filePath: string, node: WatchConfig['nodes'][0]): SQLLogEntry[] {
    const content = readFileSync(filePath, 'utf-8');
    const rows = this.parseCsv(content);
    const lastOffset = this.offsets.get(filePath) ?? 0;

    if (rows.length < lastOffset) {
      this.offsets.set(filePath, 0);
    }

    const startIndex = this.offsets.get(filePath) ?? 0;
    const newRows = rows.slice(startIndex);
    const entries = newRows
      .map(row => this.csvRowToEntry(row, node.name))
      .filter((entry): entry is SQLLogEntry => entry !== null);

    this.offsets.set(filePath, rows.length);
    return entries;
  }

  private async scanFile(filePath: string, node: WatchConfig['nodes'][0]): Promise<SQLLogEntry[]> {
    const stat = statSync(filePath);
    const lastOffset = this.offsets.get(filePath) ?? 0;

    // 文件还没轮转，从上次位置继续读
    // 文件被轮转了（变小了），从头开始读
    if (stat.size < lastOffset) {
      this.offsets.set(filePath, 0);
    }

    const entries: SQLLogEntry[] = [];
    let content = '';

    if (stat.size > lastOffset) {
      // 读取新增内容
      const fd = await this.openFile(filePath);
      try {
        content = await this.readFromOffset(fd, lastOffset, stat.size - lastOffset);
      } finally {
        await this.closeFile(fd);
      }

      // 解析日志
      const newEntries = this.aggregator.aggregate(content);

      for (const entry of newEntries) {
        const sqlEntry = this.parser.extractSQLInfo(entry);
        sqlEntry.sourceNode = node.name;
        entries.push(sqlEntry);
      }

      // 更新偏移量
      this.offsets.set(filePath, stat.size);
    }

    return entries;
  }

  private parseCsv(content: string): CSVRow[] {
    const normalized = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
    const rows: string[][] = [];
    let currentRow: string[] = [];
    let currentField = '';
    let inQuotes = false;

    for (let i = 0; i < normalized.length; i += 1) {
      const char = normalized[i];
      const nextChar = normalized[i + 1];

      if (char === '"') {
        if (inQuotes && nextChar === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
        continue;
      }

      if (char === ',' && !inQuotes) {
        currentRow.push(currentField);
        currentField = '';
        continue;
      }

      if ((char === '\n' || char === '\r') && !inQuotes) {
        if (char === '\r' && nextChar === '\n') {
          i += 1;
        }
        currentRow.push(currentField);
        rows.push(currentRow);
        currentRow = [];
        currentField = '';
        continue;
      }

      currentField += char;
    }

    if (currentField.length > 0 || currentRow.length > 0) {
      currentRow.push(currentField);
      rows.push(currentRow);
    }

    if (rows.length === 0) {
      return [];
    }

    const headers = rows[0];
    return rows
      .slice(1)
      .filter(row => row.some(cell => cell !== ''))
      .map(row => {
        const record: CSVRow = {};
        headers.forEach((header, index) => {
          record[header] = row[index] ?? '';
        });
        return record;
      });
  }

  private csvRowToEntry(row: CSVRow, sourceNode: string): SQLLogEntry | null {
    const queryId = this.getCsvValue(row, ['SQL ID', 'sqlId']);
    const sessionHandle = this.getCsvValue(row, ['session id', 'sessionId']);
    const sqlText = this.getCsvValue(row, ['SQL 内容', 'sqlContent']);
    const status = this.getCsvValue(row, ['状态', 'status']).toUpperCase();
    const errMessage = this.getCsvValue(row, ['errMessage']);
    const duration = this.getCsvValue(row, ['执行耗时(ms)', 'duration']);
    const startTime = this.parseCsvDate(this.getCsvValue(row, ['开始时间', 'submissionTime']));
    const endTime = this.parseCsvDate(this.getCsvValue(row, ['结束时间', 'completionTime']));
    const timestamp = startTime ?? endTime;
    const durationMs = duration ? Number(duration) : undefined;

    if (!timestamp) {
      return null;
    }

    const isAbnormal = status !== 'SUCCESS' || Boolean(errMessage.trim());
    const messageParts = [
      errMessage.trim(),
      status && status !== 'SUCCESS' ? `Task status: ${status}` : '',
      duration ? `Duration(ms): ${duration}` : '',
    ].filter(Boolean);

    return {
      timestamp,
      level: isAbnormal ? 'ERROR' : 'INFO',
      logger: 'sql-exec.csv',
      thread: sessionHandle ? `session-${sessionHandle}` : 'sql-exec-csv',
      message: messageParts.join('\n') || 'SUCCESS',
      raw: JSON.stringify(row),
      queryId: queryId || undefined,
      sessionHandle: sessionHandle || undefined,
      sqlText: sqlText || undefined,
      executionStatus: status || undefined,
      durationMs: durationMs !== undefined && !Number.isNaN(durationMs) ? durationMs : undefined,
      startTime: startTime || undefined,
      endTime: endTime || undefined,
      sourceNode,
    };
  }

  private getCsvValue(row: CSVRow, keys: string[]): string {
    for (const key of keys) {
      if (row[key] !== undefined) {
        return row[key];
      }
    }
    return '';
  }

  private parseCsvDate(value: string): Date | null {
    if (!value) {
      return null;
    }

    const normalized = value.trim().replace(' ', 'T');
    const parsed = new Date(normalized);
    if (Number.isNaN(parsed.getTime())) {
      return null;
    }
    return parsed;
  }

  /**
   * 扫描专用日志文件
   */
  private async scanSpecializedLog(node: WatchConfig['nodes'][0]): Promise<void> {
    const pattern = join(node.logPath, node.filePattern);
    const files = await glob(pattern);

    for (const file of files) {
      try {
        const stat = statSync(file);
        const lastOffset = this.offsets.get(file) ?? 0;

        // 文件被轮转了，从头开始读
        if (stat.size < lastOffset) {
          this.offsets.set(file, 0);
        }

        if (stat.size > lastOffset) {
          // 读取新增内容
          const fd = await this.openFile(file);
          let content = '';
          try {
            content = await this.readFromOffset(fd, lastOffset, stat.size - lastOffset);
          } finally {
            await this.closeFile(fd);
          }

          // 解析专用日志
          const entry = this.parseSpecializedLog(content, node.logType, node.name);

          if (entry) {
            this.specializedEntries.push(entry);
          }

          // 更新偏移量
          this.offsets.set(file, stat.size);
        }
      } catch (e) {
        console.error(`Error scanning specialized log ${file}:`, e);
      }
    }

    // 限制内存中的专用日志数量
    if (this.specializedEntries.length > 10000) {
      this.specializedEntries = this.specializedEntries.slice(-5000);
    }
  }

  /**
   * 解析专用日志内容
   */
  private parseSpecializedLog(content: string, logType: LogType, sourceNode: string): SpecializedEntry | null {
    const entry: SpecializedEntry = {
      timestamp: new Date(),
      sourceNode
    };

    try {
      switch (logType) {
        case 'qtrace':
          entry.qtrace = this.qtraceParser.parse(content) || undefined;
          if (entry.qtrace) {
            entry.queryId = entry.qtrace.queryId;
            entry.timestamp = entry.qtrace.startTime;
          }
          break;

        case 'jmap':
          entry.jmap = this.jmapParser.parse(content);
          break;

        case 'jstack':
          entry.jstack = this.jstackParser.parse(content);
          break;

        case 'jstat':
          entry.jstat = this.jstatParser.parse(content);
          break;

        case 'linux':
          // Linux指标可能有多种类型，需要根据文件名判断
          if (content.includes('%user') || content.includes('CPU')) {
            entry.linux = this.linuxParser.parse(content, 'cpu');
          } else if (content.includes('Mem:') || content.includes('Swap:')) {
            entry.linux = this.linuxParser.parse(content, 'memory');
          } else if (content.includes('Device:') || content.includes('avgqu-sz')) {
            entry.linux = this.linuxParser.parse(content, 'disk');
          } else if (content.includes('IFACE') || content.includes('rxby') || content.includes('txby')) {
            entry.linux = this.linuxParser.parse(content, 'network');
          } else {
            // 默认尝试CPU解析
            entry.linux = this.linuxParser.parse(content, 'cpu');
          }
          break;

        default:
          return null;
      }

      return entry;
    } catch (e) {
      console.error(`Failed to parse ${logType} log:`, e);
      return null;
    }
  }

  /**
   * 根据 queryId 获取关联的专用日志
   */
  getSpecializedEntriesForQuery(queryId: string): {
    qtrace?: QtraceEntry;
    jmap?: JmapEntry;
    jstack?: JstackEntry;
    jstat?: JstatEntry;
    linux?: LinuxMetrics[];
  } {
    const result: {
      qtrace?: QtraceEntry;
      jmap?: JmapEntry;
      jstack?: JstackEntry;
      jstat?: JstatEntry;
      linux?: LinuxMetrics[];
    } = {
      linux: []
    };

    for (const entry of this.specializedEntries) {
      if (entry.queryId === queryId) {
        if (entry.qtrace) result.qtrace = entry.qtrace;
        if (entry.jmap) result.jmap = entry.jmap;
        if (entry.jstack) result.jstack = entry.jstack;
        if (entry.jstat) result.jstat = entry.jstat;
      }
      if (entry.linux) result.linux!.push(entry.linux);
    }

    return result;
  }

  /**
   * 获取最近的专用日志条目
   */
  getRecentSpecializedEntries(count: number = 100): SpecializedEntry[] {
    return this.specializedEntries.slice(-count);
  }

  private openFile(filePath: string): Promise<number> {
    return new Promise((resolve, reject) => {
      import('fs').then(fs => {
        fs.open(filePath, 'r', (err, fd) => {
          if (err) reject(err);
          else resolve(fd);
        });
      });
    });
  }

  private readFromOffset(fd: number, offset: number, length: number): Promise<string> {
    return new Promise((resolve, reject) => {
      import('fs').then(fs => {
        const buffer = Buffer.alloc(length);
        fs.read(fd, buffer, 0, length, offset, (err, bytesRead) => {
          if (err) reject(err);
          else resolve(buffer.toString('utf-8', 0, bytesRead));
        });
      });
    });
  }

  private closeFile(fd: number): Promise<void> {
    return new Promise((resolve, reject) => {
      import('fs').then(fs => {
        fs.close(fd, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    });
  }

  /**
   * 获取配置
   */
  getConfig(): WatchConfig {
    return this.config;
  }
}
