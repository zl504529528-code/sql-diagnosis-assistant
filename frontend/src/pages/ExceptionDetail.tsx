import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Card, Tag, Button, Spin, Descriptions, Timeline, Typography, Alert, Tabs, Steps, Badge, Divider, Empty } from 'antd';
import {
  LeftOutlined, BugOutlined, WarningOutlined, CloseCircleOutlined, ExclamationCircleOutlined,
  HddOutlined, AlertOutlined, BarChartOutlined, LinuxOutlined, CheckCircleOutlined, FileTextOutlined
} from '@ant-design/icons';
import { api, ExceptionRecord, AssociatedLog } from '../api/client';
import { EXCEPTION_TYPE_CONFIG, getStageIndex, getStageInfo, SQL_LIFECYCLE_STAGES } from '../constants/sqlLifecycle';

const { Text, Paragraph } = Typography;

// 诊断类型配置
const DIAGNOSIS_CONFIG: Record<string, { color: string; icon: React.ReactNode }> = {
  HIGH: { color: '#f5222d', icon: <CloseCircleOutlined /> },
  MEDIUM: { color: '#fa8c16', icon: <ExclamationCircleOutlined /> },
  LOW: { color: '#1890ff', icon: <WarningOutlined /> },
  INFO: { color: '#52c41a', icon: <CheckCircleOutlined /> },
};

// 技能包配置
const SKILL_PACKAGES = [
  { key: 'log', label: '日志诊断', icon: <FileTextOutlined />, color: '#1890ff' },
  { key: 'jmap', label: 'JVM堆内存', icon: <HddOutlined />, color: '#722ed1' },
  { key: 'jstack', label: 'JVM线程', icon: <AlertOutlined />, color: '#13c2c2' },
  { key: 'jstat', label: 'GC统计', icon: <BarChartOutlined />, color: '#faad14' },
  { key: 'linux', label: '系统资源', icon: <LinuxOutlined />, color: '#fa8c16' },
];

export default function ExceptionDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [exception, setException] = useState<ExceptionRecord | null>(null);
  const [serverLogs, setServerLogs] = useState<AssociatedLog[]>([]);
  const [executorLogs, setExecutorLogs] = useState<AssociatedLog[]>([]);
  const [activeSkillTab, setActiveSkillTab] = useState('log');

  useEffect(() => {
    if (id) {
      fetchData();
    }
  }, [id]);

  const fetchData = async () => {
    setLoading(true);
    try {
      const [detailRes, logsRes] = await Promise.all([
        api.getException(parseInt(id!)),
        api.getExceptionLogs(parseInt(id!)),
      ]);

      if (detailRes.data.success) {
        setException(detailRes.data.data);
      }
      if (logsRes.data.success) {
        setServerLogs(logsRes.data.data.serverLogs);
        setExecutorLogs(logsRes.data.data.executorLogs);
      }
    } catch (e) {
      console.error('Failed to fetch data:', e);
    } finally {
      setLoading(false);
    }
  };

  const renderLogTimeline = (logs: AssociatedLog[]) => {
    if (logs.length === 0) {
      return <Empty description="暂无日志" image={Empty.PRESENTED_IMAGE_SIMPLE} />;
    }

    const items = logs.map(log => ({
      color: log.level === 'ERROR' ? 'red' : log.level === 'WARN' ? 'orange' : 'blue',
      children: (
        <div className="flex items-start gap-2 py-1">
          <span className="text-gray-400 shrink-0 text-xs">
            {new Date(log.timestamp).toLocaleTimeString('zh-CN')}
          </span>
          <span className={`px-1.5 py-0.5 rounded text-xs shrink-0 ${
            log.level === 'ERROR' ? 'bg-red-900 text-red-300' :
            log.level === 'WARN' ? 'bg-yellow-900 text-yellow-300' :
            'bg-blue-900 text-blue-300'
          }`}>
            {log.level}
          </span>
          <span className="text-gray-500 shrink-0 max-w-[120px] truncate text-xs">{log.logger}</span>
          <pre className="text-gray-300 whitespace-pre-wrap break-all flex-1 text-xs">
            {log.message}
          </pre>
        </div>
      ),
    }));

    return <Timeline items={items} className="mt-4" />;
  };

  const getRuleSourceLabel = (source?: string) => {
    switch (source) {
      case 'custom':
        return '自定义规则';
      case 'builtin':
        return '内置规则';
      case 'fallback':
        return '兜底规则';
      default:
        return '规则';
    }
  };

  // 模拟诊断结果（实际应该从API获取）
  const mockDiagnoses = exception ? [
    {
      skillPackage: 'log',
      diagnosisType: 'exception_match',
      severity: exception.severity as 'HIGH' | 'MEDIUM' | 'LOW',
      title: `匹配规则: ${getRuleSourceLabel(exception.matchedRuleSource)} / ${exception.matchedRuleTitle || EXCEPTION_TYPE_CONFIG[exception.exceptionType]?.label || exception.exceptionType}`,
      description: exception.errorMessage,
      suggestion: exception.diagnosisAdvice,
      ruleSource: exception.matchedRuleSource,
      ruleName: exception.matchedRuleName,
      ruleTitle: exception.matchedRuleTitle,
    },
    {
      skillPackage: 'log',
      diagnosisType: 'error_density',
      severity: 'MEDIUM',
      title: '错误日志密度较高',
      description: `在相关日志中发现 ${serverLogs.filter(l => l.level === 'ERROR').length} 条 ERROR 级别日志`,
      suggestion: '建议检查最近的代码变更或数据异常',
    },
  ] : [];

  const renderDiagnosis = () => {
    if (mockDiagnoses.length === 0) {
      return <Empty description="暂无诊断结果" image={Empty.PRESENTED_IMAGE_SIMPLE} />;
    }

    // 按技能包分组
    const bySkill = mockDiagnoses.reduce((acc, d) => {
      if (!acc[d.skillPackage]) acc[d.skillPackage] = [];
      acc[d.skillPackage].push(d);
      return acc;
    }, {} as Record<string, typeof mockDiagnoses>);

    // 按严重度排序
    const severityOrder: Record<string, number> = { HIGH: 0, MEDIUM: 1, LOW: 2, INFO: 3 };
    const sortedDiagnoses = [...mockDiagnoses].sort(
      (a, b) => (severityOrder[a.severity] || 99) - (severityOrder[b.severity] || 99)
    );

    return (
      <div className="space-y-4">
        {/* 技能包选择器 */}
        <div className="flex gap-2 mb-4">
          {SKILL_PACKAGES.map(skill => (
            <Tag
              key={skill.key}
              icon={skill.icon}
              color={activeSkillTab === skill.key ? skill.color : undefined}
              onClick={() => setActiveSkillTab(skill.key)}
              className={`cursor-pointer px-3 py-1 ${
                activeSkillTab === skill.key ? 'ring-2 ring-offset-1' : 'opacity-60 hover:opacity-100'
              }`}
              style={{ borderColor: activeSkillTab === skill.key ? skill.color : undefined }}
            >
              {skill.label}
              {bySkill[skill.key] && (
                <Badge
                  count={bySkill[skill.key].length}
                  size="small"
                  style={{ backgroundColor: skill.color, marginLeft: 8 }}
                />
              )}
            </Tag>
          ))}
        </div>

        {/* 诊断结果列表 */}
        {sortedDiagnoses
          .filter(d => d.skillPackage === activeSkillTab)
          .map((diagnosis, idx) => {
            const config = DIAGNOSIS_CONFIG[diagnosis.severity] || DIAGNOSIS_CONFIG.INFO;
            return (
              <Card
                key={idx}
                size="small"
                className="border-l-4 shadow-sm"
                style={{ borderLeftColor: config.color }}
              >
                <div className="flex items-start gap-3">
                  <Tag icon={config.icon} color={config.color} className="shrink-0">
                    {diagnosis.severity === 'HIGH' ? '高' : diagnosis.severity === 'MEDIUM' ? '中' : diagnosis.severity === 'LOW' ? '低' : '信息'}
                  </Tag>
                  <div className="flex-1">
                    <div className="font-medium text-gray-800 mb-1">{diagnosis.title}</div>
                    {(diagnosis.ruleSource || diagnosis.ruleName) && (
                      <div className="mb-2 flex flex-wrap gap-2">
                        {diagnosis.ruleSource && (
                          <Tag color={diagnosis.ruleSource === 'custom' ? 'gold' : diagnosis.ruleSource === 'builtin' ? 'blue' : 'default'}>
                            {getRuleSourceLabel(diagnosis.ruleSource)}
                          </Tag>
                        )}
                        {diagnosis.ruleName && (
                          <Tag>{diagnosis.ruleName}</Tag>
                        )}
                      </div>
                    )}
                    {diagnosis.description && (
                      <Paragraph type="secondary" className="text-xs mb-2" ellipsis={{ rows: 2 }}>
                        {diagnosis.description}
                      </Paragraph>
                    )}
                    {diagnosis.suggestion && (
                      <Alert
                        type="info"
                        message={<span className="text-xs">{diagnosis.suggestion}</span>}
                        className="bg-blue-50 border-blue-200"
                      />
                    )}
                  </div>
                </div>
              </Card>
            );
          })}

        {sortedDiagnoses.filter(d => d.skillPackage === activeSkillTab).length === 0 && (
          <Empty description={`${SKILL_PACKAGES.find(s => s.key === activeSkillTab)?.label} 暂无诊断结果`} />
        )}
      </div>
    );
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center h-screen bg-gradient-to-br from-slate-50 to-slate-100">
        <Spin size="large" tip="加载中..." />
      </div>
    );
  }

  if (!exception) {
    return (
      <Card className="m-6">
        <Alert type="error" message="未找到该异常记录" />
      </Card>
    );
  }

  const exceptionConfig = EXCEPTION_TYPE_CONFIG[exception.exceptionType] || { label: exception.exceptionType, color: '#8c8c8c', stage: 'UNKNOWN', icon: <BugOutlined /> };
  const currentStage = getStageInfo(exception.sqlStage || 'UNKNOWN');
  const currentStageIndex = getStageIndex(exception.sqlStage || 'UNKNOWN');

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-slate-100 p-6">
      {/* 顶部导航 */}
      <div className="flex items-center gap-4 mb-6">
        <Button icon={<LeftOutlined />} onClick={() => navigate('/exceptions')} className="shadow-sm bg-white">
          返回列表
        </Button>
        <div className="flex-1">
          <h1 className="text-xl font-bold text-gray-800">异常信息详情</h1>
          <Text type="secondary" className="text-sm">ID: {id}</Text>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Text type="secondary" className="text-xs">异常类型</Text>
          <Tag icon={exceptionConfig.icon} color={exceptionConfig.color} className="text-base px-4 py-1">
            {exceptionConfig.label}
          </Tag>
        </div>
      </div>

      {/* SQL 生命周期流程图 */}
      <Card className="mb-6 shadow-sm border-0 bg-white" title={<span className="text-lg font-semibold">📊 SQL 诊断生命周期</span>}>
        <Steps
          current={currentStageIndex - 1}
          status="error"
          size="small"
          className="px-4"
          items={SQL_LIFECYCLE_STAGES
            .filter(stage => stage.stage !== 'UNKNOWN')
            .map(s => ({
            title: (
              <span className={`text-xs ${s.order === currentStageIndex ? 'font-bold text-red-600' : ''}`}>
                {s.detailIcon} {s.name}
              </span>
            ),
            description: s.order === currentStageIndex ? (
              <span className="text-red-500 text-xs">⚠️ 当前阶段</span>
            ) : null,
            status: s.order === currentStageIndex ? 'error' : s.order < currentStageIndex ? 'finish' : 'wait',
          }))}
        />
      </Card>

      {/* 异常信息卡 */}
      <Card className="mb-6 shadow-sm border-0 bg-white" title={<span className="font-semibold">📋 异常信息</span>}>
        <Descriptions column={{ xs: 1, sm: 1, md: 2 }} bordered size="small" labelStyle={{ width: 120 }}>
          <Descriptions.Item label="Session ID">
            <Text code copyable className="bg-gray-100 px-2 py-1 rounded">
              {exception.sessionHandle || '-'}
            </Text>
          </Descriptions.Item>
          <Descriptions.Item label="SQL ID">
            <Text code copyable className="bg-gray-100 px-2 py-1 rounded">
              {exception.queryId || '-'}
            </Text>
          </Descriptions.Item>
          <Descriptions.Item label="所属阶段">
            <Tag icon={currentStage.detailIcon} color={currentStage.color}>
              {currentStage.name}
            </Tag>
          </Descriptions.Item>
          <Descriptions.Item label="异常类型">
            <Tag icon={exceptionConfig.icon} color={exceptionConfig.color}>
              {exceptionConfig.label}
            </Tag>
          </Descriptions.Item>
          <Descriptions.Item label="严重程度">
            <Badge
              color={exception.severity === 'HIGH' ? '#f5222d' : exception.severity === 'MEDIUM' ? '#fa8c16' : '#1890ff'}
              text={exception.severity === 'HIGH' ? '高' : exception.severity === 'MEDIUM' ? '中' : '低'}
            />
          </Descriptions.Item>
          <Descriptions.Item label="发生时间">
            {new Date(exception.createdAt).toLocaleString('zh-CN')}
          </Descriptions.Item>
          <Descriptions.Item label="来源节点">
            {exception.sourceNode || '-'}
          </Descriptions.Item>
          <Descriptions.Item label="SQL" span={2}>
            {exception.sqlText ? (
              <pre className="bg-gray-900 text-green-400 p-4 rounded-lg text-xs overflow-auto max-h-56 whitespace-pre-wrap break-all">
                {exception.sqlText}
              </pre>
            ) : <Text type="secondary">-</Text>}
          </Descriptions.Item>
        </Descriptions>
      </Card>

      {/* 诊断结果 */}
      <Card className="mb-6 shadow-sm border-0 bg-white" title={<span className="font-semibold">🔍 智能诊断</span>}>
        {renderDiagnosis()}
      </Card>

      {/* 原因与建议 */}
      <Card
        className="mb-6 shadow-sm border-0 bg-white"
        title={<span className="font-semibold">💡 原因与建议</span>}
      >
        <Alert
          type="warning"
          message={exception.rootCause}
          showIcon
          icon={<WarningOutlined style={{ color: currentStage.color }} />}
          style={{ borderRadius: 12, marginBottom: 16 }}
        />
        <Alert
          type="info"
          message={exception.diagnosisAdvice}
          showIcon
          icon={<ExclamationCircleOutlined style={{ color: currentStage.color }} />}
          style={{ borderRadius: 12 }}
        />
        <Divider />
        <div className="text-xs text-gray-500">
          <p><strong>阶段说明：</strong>{currentStage.description}</p>
        </div>
      </Card>

      {/* 错误信息 */}
      <Card className="mb-6 shadow-sm border-0 bg-white" title={<span className="font-semibold">🔴 错误信息</span>}>
        <Alert
          type="error"
          message={<div className="text-sm font-semibold">完整错误信息</div>}
          description={<pre className="whitespace-pre-wrap break-all text-sm font-mono mb-0">{exception.errorMessage}</pre>}
          style={{ borderRadius: 12 }}
        />
      </Card>

      {/* 日志 */}
      <Card className="shadow-sm border-0 bg-white" title={<span className="font-semibold">📜 关联日志</span>}>
        <Tabs
          items={[
            {
              key: 'server',
              label: (
                <span className="flex items-center gap-2">
                  Server 日志
                  <Badge count={serverLogs.length} style={{ backgroundColor: '#1890ff' }} />
                </span>
              ),
              children: <div className="bg-gray-900 rounded-xl p-4 font-mono text-xs max-h-96 overflow-auto">
                {renderLogTimeline(serverLogs)}
              </div>,
            },
            {
              key: 'executor',
              label: (
                <span className="flex items-center gap-2">
                  Executor 日志
                  <Badge count={executorLogs.length} style={{ backgroundColor: '#722ed1' }} />
                </span>
              ),
              children: <div className="bg-gray-900 rounded-xl p-4 font-mono text-xs max-h-96 overflow-auto">
                {renderLogTimeline(executorLogs)}
              </div>,
            },
            {
              key: 'all',
              label: (
                <span className="flex items-center gap-2">
                  完整时间线
                  <Badge count={serverLogs.length + executorLogs.length} style={{ backgroundColor: '#13c2c2' }} />
                </span>
              ),
              children: <div className="bg-gray-900 rounded-xl p-4 font-mono text-xs max-h-96 overflow-auto">
                {renderLogTimeline(
                  [...serverLogs, ...executorLogs].sort(
                    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
                  )
                )}
              </div>,
            },
          ]}
        />
      </Card>
    </div>
  );
}
