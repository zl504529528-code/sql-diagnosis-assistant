import React from 'react';
import {
  BugOutlined,
  CloseCircleOutlined,
  CloudServerOutlined,
  DatabaseOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  SettingOutlined,
  SyncOutlined,
  ToolOutlined,
} from '@ant-design/icons';

export const SQL_LIFECYCLE_STAGES = [
  { stage: 'PARSE', name: '语法解析', order: 1, icon: '📝', detailIcon: <ExperimentOutlined />, color: '#722ed1', errorColor: '#f5222d', description: 'SQL 解析成 AST，定位语法与入口校验问题' },
  { stage: 'SEMANTIC_ANALYSIS', name: '语义分析', order: 2, icon: '🔍', detailIcon: <ToolOutlined />, color: '#13c2c2', errorColor: '#f5222d', description: '类型检查、表/列解析、权限校验' },
  { stage: 'LOGICAL_PLAN', name: '逻辑计划', order: 3, icon: '🔀', detailIcon: <SyncOutlined />, color: '#2db7f5', errorColor: '#f5222d', description: '生成逻辑操作符树并确定算子结构' },
  { stage: 'PHYSICAL_PLAN', name: '物理计划', order: 4, icon: '🗺️', detailIcon: <SettingOutlined />, color: '#fa8c16', errorColor: '#f5222d', description: '生成执行任务与资源需求' },
  { stage: 'EXECUTION', name: '执行', order: 5, icon: '⚙️', detailIcon: <CloudServerOutlined />, color: '#f5222d', errorColor: '#f5222d', description: 'Execution Engine 运行 DAG 中的 stages' },
  { stage: 'DATA_SUBMIT', name: '数据提交', order: 6, icon: '✅', detailIcon: <DatabaseOutlined />, color: '#52c41a', errorColor: '#52c41a', description: '合并数据访问、结果返回与最终回传阶段' },
  { stage: 'UNKNOWN', name: '未知', order: 99, icon: '❓', detailIcon: <BugOutlined />, color: '#8c8c8c', errorColor: '#8c8c8c', description: '未能从服务端状态或规则中确定具体阶段' },
] as const;

export const EXCEPTION_TYPE_CONFIG: Record<string, { label: string; color: string; stage: string; icon: React.ReactNode }> = {
  SUBMISSION_ERROR: { label: '提交错误', color: '#8c8c8c', stage: 'PARSE', icon: <ExclamationCircleOutlined /> },
  QUEUE_FULL: { label: '队列满', color: '#fa8c16', stage: 'PARSE', icon: <ExclamationCircleOutlined /> },
  CONNECTION_ERROR: { label: '连接错误', color: '#f5222d', stage: 'PARSE', icon: <CloseCircleOutlined /> },
  AUTH_ERROR: { label: '认证失败', color: '#f5222d', stage: 'PARSE', icon: <CloseCircleOutlined /> },
  SESSION_ERROR: { label: '会话错误', color: '#fa8c16', stage: 'PARSE', icon: <ExclamationCircleOutlined /> },
  SYNTAX_ERROR: { label: '语法错误', color: '#f5222d', stage: 'PARSE', icon: <CloseCircleOutlined /> },
  SEMANTIC_ERROR: { label: '语义错误', color: '#f5222d', stage: 'SEMANTIC_ANALYSIS', icon: <CloseCircleOutlined /> },
  PERMISSION_DENIED: { label: '权限不足', color: '#f5222d', stage: 'SEMANTIC_ANALYSIS', icon: <CloseCircleOutlined /> },
  TYPE_ERROR: { label: '类型错误', color: '#fa8c16', stage: 'SEMANTIC_ANALYSIS', icon: <ExclamationCircleOutlined /> },
  LOGICAL_PLAN_ERROR: { label: '逻辑计划错误', color: '#f5222d', stage: 'LOGICAL_PLAN', icon: <CloseCircleOutlined /> },
  LOGICAL_OPT_SKIP: { label: '逻辑优化跳过', color: '#1890ff', stage: 'LOGICAL_PLAN', icon: <SyncOutlined /> },
  LOGICAL_OPT_ERROR: { label: '逻辑优化错误', color: '#fa8c16', stage: 'LOGICAL_PLAN', icon: <ExclamationCircleOutlined /> },
  PHYSICAL_PLAN_ERROR: { label: '物理计划错误', color: '#f5222d', stage: 'PHYSICAL_PLAN', icon: <CloseCircleOutlined /> },
  RESOURCE_LIMIT: { label: '资源限制', color: '#f5222d', stage: 'PHYSICAL_PLAN', icon: <CloseCircleOutlined /> },
  PHYSICAL_OPT_SKIP: { label: '物理优化跳过', color: '#1890ff', stage: 'PHYSICAL_PLAN', icon: <SyncOutlined /> },
  PHYSICAL_OPT_ERROR: { label: '物理优化错误', color: '#fa8c16', stage: 'PHYSICAL_PLAN', icon: <ExclamationCircleOutlined /> },
  EXECUTION_ERROR: { label: '执行错误', color: '#f5222d', stage: 'EXECUTION', icon: <CloseCircleOutlined /> },
  LOCK_TIMEOUT: { label: '锁等待超时', color: '#fa8c16', stage: 'EXECUTION', icon: <ExclamationCircleOutlined /> },
  DEADLOCK: { label: '死锁', color: '#f5222d', stage: 'EXECUTION', icon: <CloseCircleOutlined /> },
  MEMORY_EXCEEDED: { label: '内存不足', color: '#f5222d', stage: 'EXECUTION', icon: <CloseCircleOutlined /> },
  TASK_TIMEOUT: { label: '任务超时', color: '#fa8c16', stage: 'EXECUTION', icon: <ExclamationCircleOutlined /> },
  MR_JOB_ERROR: { label: 'MR任务错误', color: '#f5222d', stage: 'EXECUTION', icon: <CloseCircleOutlined /> },
  DATA_ACCESS_ERROR: { label: '数据访问错误', color: '#f5222d', stage: 'DATA_SUBMIT', icon: <CloseCircleOutlined /> },
  IO_ERROR: { label: 'IO错误', color: '#f5222d', stage: 'DATA_SUBMIT', icon: <CloseCircleOutlined /> },
  TYPE_MISMATCH: { label: '类型不匹配', color: '#fa8c16', stage: 'DATA_SUBMIT', icon: <ExclamationCircleOutlined /> },
  RESULT_ERROR: { label: '结果返回错误', color: '#fa8c16', stage: 'DATA_SUBMIT', icon: <ExclamationCircleOutlined /> },
  OPTIMIZATION_SKIP: { label: '优化跳过', color: '#1890ff', stage: 'PHYSICAL_PLAN', icon: <SyncOutlined /> },
  OPTIMIZATION_WARN: { label: '优化警告', color: '#fa8c16', stage: 'PHYSICAL_PLAN', icon: <ExclamationCircleOutlined /> },
  UNKNOWN: { label: '未知错误', color: '#8c8c8c', stage: 'UNKNOWN', icon: <BugOutlined /> },
};

export function getStageInfo(stage?: string) {
  return SQL_LIFECYCLE_STAGES.find(item => item.stage === stage) || SQL_LIFECYCLE_STAGES[SQL_LIFECYCLE_STAGES.length - 1];
}

export function getStageName(stage?: string): string {
  return getStageInfo(stage).name;
}

export function getStageIndex(stage?: string): number {
  return getStageInfo(stage).order;
}
