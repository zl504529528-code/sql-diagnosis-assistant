import { useState, useEffect } from 'react';
import { Table, Tag, Input, Select, Button, Card, Row, Col, Statistic, Spin, Badge, message, Modal, Typography } from 'antd';
import { useNavigate } from 'react-router-dom';
import { api, ExceptionRecord, ExceptionStats, OverviewStats } from '../api/client';
import { SyncOutlined, BugOutlined, ReloadOutlined } from '@ant-design/icons';
import { EXCEPTION_TYPE_CONFIG, getStageInfo, getStageName, SQL_LIFECYCLE_STAGES } from '../constants/sqlLifecycle';

const { Search } = Input;
const { Paragraph } = Typography;

const SLOW_TASK_TYPES = new Set(['TASK_TIMEOUT', 'LOCK_TIMEOUT']);
const NON_FAILURE_TYPES = new Set<string>();

function clampText(value?: string, maxLength: number = 5000): string {
  if (!value) {
    return '-';
  }

  return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;
}

function formatDateTime(value?: string) {
  if (!value) {
    return '-';
  }

  return new Date(value).toLocaleString('zh-CN');
}

function formatDuration(value?: number) {
  if (value === undefined || value === null || Number.isNaN(value)) {
    return '-';
  }

  if (value < 1000) {
    return `${value} ms`;
  }

  return `${(value / 1000).toFixed(2)} s`;
}

function getStatusTagColor(status?: string) {
  switch ((status || '').toUpperCase()) {
    case 'SUCCESS':
      return 'green';
    case 'FAILED':
    case 'ERROR':
      return 'red';
    case 'CANCELLED':
      return 'orange';
    case 'RUNNING':
      return 'blue';
    default:
      return 'default';
  }
}

export default function ExceptionList() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [exceptions, setExceptions] = useState<ExceptionRecord[]>([]);
  const [stats, setStats] = useState<ExceptionStats[]>([]);
  const [overview, setOverview] = useState<OverviewStats>({ recent24hCount: 0, lastRescanAffectedExceptions: 0 });
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string | undefined>();
  const [selectedStage, setSelectedStage] = useState<string | null>(null);
  const [rescanning, setRescanning] = useState(false);

  // 点击阶段筛选
  const handleStageClick = (stage: string) => {
    if (selectedStage === stage) {
      setSelectedStage(null);
    } else {
      setSelectedStage(stage);
    }
    setPage(1);
  };

  useEffect(() => {
    fetchStats();
    fetchOverview();
  }, []);

  useEffect(() => {
    fetchExceptions();
  }, [page, limit, search, typeFilter]);

  const fetchStats = async () => {
    try {
      const res = await api.getStats();
      if (res.data.success) {
        setStats(res.data.data);
      }
    } catch (e) {
      console.error('Failed to fetch stats:', e);
    }
  };

  const fetchOverview = async () => {
    try {
      const res = await api.getOverview();
      if (res.data.success) {
        setOverview(res.data.data);
      }
    } catch (e) {
      console.error('Failed to fetch overview:', e);
    }
  };

  const fetchExceptions = async () => {
    setLoading(true);
    try {
      const res = await api.getExceptions({
        page,
        limit,
        search: search || undefined,
        type: typeFilter,
      });
      if (res.data.success) {
        setExceptions(res.data.data);
        setTotal(res.data.total);
      }
    } catch (e) {
      console.error('Failed to fetch exceptions:', e);
    } finally {
      setLoading(false);
    }
  };

  const handleRescan = () => {
    Modal.confirm({
      title: '按规则重新扫描异常任务',
      content: '将基于最新启用的规则重新比对异常结果，并统计新增或发生变化的异常记录。这个过程可能持续几十秒。',
      okText: '开始重扫',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        setRescanning(true);
        try {
          const res = await api.triggerRescan();
          if (res.data.success) {
            message.success(`重扫完成：扫描 ${res.data.data.scannedEntries} 条任务，新增 ${res.data.data.newExceptions} 条，变更 ${res.data.data.changedExceptions} 条异常`);
            setPage(1);
            await Promise.all([fetchStats(), fetchExceptions(), fetchOverview()]);
          }
        } catch (e: any) {
          message.error(e?.response?.data?.error || '重扫失败');
        } finally {
          setRescanning(false);
        }
      }
    });
  };

  // 计算每个阶段的异常数量 - 基于统计数据，按异常类型映射到阶段
  const getStageCount = (stage: string) => {
    return stats
      .filter(s => {
        const config = EXCEPTION_TYPE_CONFIG[s.exception_type];
        return config?.stage === stage;
      })
      .reduce((sum, s) => sum + s.count, 0);
  };

  const getSlowTaskCount = () => {
    return stats
      .filter(s => SLOW_TASK_TYPES.has(s.exception_type))
      .reduce((sum, s) => sum + s.count, 0);
  };

  const getFailedTaskCount = () => {
    return stats
      .filter(s => !SLOW_TASK_TYPES.has(s.exception_type) && !NON_FAILURE_TYPES.has(s.exception_type))
      .reduce((sum, s) => sum + s.count, 0);
  };

  const columns = [
    {
      title: 'Session ID',
      dataIndex: 'sessionHandle',
      key: 'sessionHandle',
      width: 210,
      render: (sessionHandle: string) => (
        <div className="font-mono text-xs bg-slate-100 px-2 py-1 rounded inline-block w-fit whitespace-nowrap">
          {sessionHandle || '-'}
        </div>
      ),
    },
    {
      title: 'SQL ID',
      dataIndex: 'queryId',
      key: 'queryId',
      width: 180,
      render: (queryId: string) => (
        <div className="font-mono text-xs bg-gray-100 px-2 py-1 rounded inline-block w-fit whitespace-nowrap">
          {queryId || '-'}
        </div>
      ),
    },
    {
      title: 'SQL Content',
      dataIndex: 'sqlText',
      key: 'sqlText',
      width: 320,
      render: (sqlText: string) => (
        <div onClick={(e) => e.stopPropagation()}>
          <Paragraph
            className="text-gray-700 text-xs whitespace-pre-wrap break-all my-0 font-mono"
            ellipsis={{ rows: 3, expandable: 'collapsible', symbol: '展开' }}
          >
            {clampText(sqlText)}
          </Paragraph>
        </div>
      ),
    },
    {
      title: '执行状态',
      dataIndex: 'executionStatus',
      key: 'executionStatus',
      width: 110,
      render: (executionStatus?: string) => (
        executionStatus
          ? <Tag color={getStatusTagColor(executionStatus)}>{executionStatus}</Tag>
          : <span className="text-xs text-slate-400">-</span>
      ),
    },
    {
      title: '执行耗时',
      dataIndex: 'durationMs',
      key: 'durationMs',
      width: 110,
      render: (durationMs?: number) => (
        <span className="text-xs text-slate-600">{formatDuration(durationMs)}</span>
      ),
    },
    {
      title: '开始时间',
      dataIndex: 'startTime',
      key: 'startTime',
      width: 170,
      render: (startTime?: string) => (
        <span className="text-xs text-gray-500">{formatDateTime(startTime)}</span>
      ),
    },
    {
      title: '结束时间',
      dataIndex: 'endTime',
      key: 'endTime',
      width: 170,
      render: (endTime?: string) => (
        <span className="text-xs text-gray-500">{formatDateTime(endTime)}</span>
      ),
    },
    {
      title: '异常类型',
      dataIndex: 'exceptionType',
      key: 'exceptionType',
      width: 110,
      render: (type: string) => {
        const config = EXCEPTION_TYPE_CONFIG[type] || { label: type, color: '#8c8c8c', icon: <BugOutlined /> };
        return (
          <Tag icon={config.icon} color={config.color} style={{ borderRadius: 6, fontSize: 12 }}>
            {config.label}
          </Tag>
        );
      },
    },
    {
      title: '异常阶段',
      dataIndex: 'sqlStage',
      key: 'sqlStage',
      width: 130,
      render: (stage: string, record: ExceptionRecord) => {
        const info = getStageInfo(stage);
        // 基于异常严重度设置颜色，而非基于该阶段是否有异常
        const severityColors: Record<string, string> = { HIGH: '#f5222d', MEDIUM: '#fa8c16', LOW: '#1890ff' };
        const color = severityColors[record.severity] || '#d9d9d9';
        return (
          <span className="whitespace-nowrap" style={{ color, fontWeight: 500, fontSize: 12 }}>
            {info?.icon} {getStageName(stage)}
          </span>
        );
      },
    },
    {
      title: '严重程度',
      dataIndex: 'severity',
      key: 'severity',
      width: 90,
      render: (severity: string) => {
        const colors: Record<string, string> = { HIGH: 'red', MEDIUM: 'orange', LOW: 'blue' };
        const labels: Record<string, string> = { HIGH: '高', MEDIUM: '中', LOW: '低' };
        return <Badge color={colors[severity]} text={<span style={{ fontSize: 12 }}>{labels[severity]}</span>} />;
      },
    },
    {
      title: '异常信息',
      dataIndex: 'errorMessage',
      key: 'errorMessage',
      width: 640,
      render: (msg: string) => (
        <div onClick={(e) => e.stopPropagation()}>
          <Paragraph
            className="text-gray-600 text-xs whitespace-pre-wrap break-all my-0"
            ellipsis={{ rows: 3, expandable: 'collapsible', symbol: '展开' }}
          >
            {clampText(msg)}
          </Paragraph>
        </div>
      ),
    },
  ];

  return (
    <div className="p-6 bg-gradient-to-br from-slate-50 to-slate-100 min-h-screen">
      {/* 标题区 */}
      <div className="mb-6 flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-800 mb-1">SQL 异常诊断中心</h1>
          <p className="text-gray-500 text-sm">实时监控 SQL 诊断生命周期，快速定位异常问题</p>
        </div>
        <div className="flex flex-col items-stretch gap-2 sm:items-end">
          <Button
            type="primary"
            danger
            icon={<ReloadOutlined />}
            loading={rescanning}
            onClick={handleRescan}
            className="shadow-sm"
          >
            按规则重新扫描
          </Button>
          <span className="text-xs text-gray-500 sm:text-right">
            使用当前启用规则重新比对异常并统计新增/变更
          </span>
        </div>
      </div>

      {/* 概览统计 */}
      <Row gutter={[16, 16]} className="mb-6">
        <Col xs={24} sm={12} xl={6}>
          <Card className="h-full bg-gradient-to-br from-rose-500 via-red-500 to-red-600 border-0 shadow-md hover:shadow-lg transition-shadow">
            <Statistic
              title={<span className="text-red-100 text-xs tracking-wide">失败任务数</span>}
              value={getFailedTaskCount()}
              valueStyle={{ color: '#fff', fontSize: 28, fontWeight: 600 }}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card className="h-full bg-gradient-to-br from-amber-400 via-orange-400 to-orange-500 border-0 shadow-md hover:shadow-lg transition-shadow">
            <Statistic
              title={<span className="text-orange-50 text-xs tracking-wide">慢任务数</span>}
              value={getSlowTaskCount()}
              valueStyle={{ color: '#fff', fontSize: 28, fontWeight: 600 }}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card className="h-full bg-gradient-to-br from-sky-500 via-blue-500 to-indigo-500 border-0 shadow-md hover:shadow-lg transition-shadow">
            <Statistic
              title={<span className="text-sky-100 text-xs tracking-wide">最近 24 小时新增异常</span>}
              value={overview.recent24hCount}
              valueStyle={{ color: '#fff', fontSize: 28, fontWeight: 600 }}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card className="h-full bg-gradient-to-br from-emerald-500 via-teal-500 to-cyan-500 border-0 shadow-md hover:shadow-lg transition-shadow">
            <Statistic
              title={<span className="text-emerald-100 text-xs tracking-wide">重扫新增/变更数</span>}
              value={overview.lastRescanAffectedExceptions}
              valueStyle={{ color: '#fff', fontSize: 28, fontWeight: 600 }}
            />
          </Card>
        </Col>
      </Row>

      {/* SQL 生命周期流程图 */}
      <Card className="mb-6 shadow-sm border-0" title={
        <span className="text-lg font-semibold">📊 SQL 诊断生命周期</span>
      }>
        <div className="px-2 py-3">
          <div className="mb-5 flex min-w-[760px] items-center gap-2 overflow-x-auto rounded-2xl bg-slate-100/80 p-3">
            {SQL_LIFECYCLE_STAGES
              .filter(stage => stage.stage !== 'UNKNOWN')
              .map((stage, idx, stages) => {
                const count = getStageCount(stage.stage);
                const isSelected = selectedStage === stage.stage;
                const hasError = count > 0;
                const accent = isSelected ? '#1677ff' : hasError ? stage.errorColor : '#cbd5e1';

                return (
                  <div key={stage.stage} className="flex min-w-0 flex-1 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleStageClick(stage.stage)}
                      className="group relative flex min-w-[112px] flex-1 items-center gap-3 rounded-xl border px-3 py-3 text-left transition-all duration-200 hover:-translate-y-0.5"
                      style={{
                        borderColor: accent,
                        background: isSelected ? 'linear-gradient(135deg, rgba(22,119,255,0.12), rgba(22,119,255,0.04))' : hasError ? `${stage.errorColor}10` : '#ffffff',
                        boxShadow: isSelected ? '0 10px 25px rgba(22,119,255,0.16)' : hasError ? `0 8px 20px ${stage.errorColor}22` : '0 2px 8px rgba(15,23,42,0.06)',
                      }}
                    >
                      <div
                        className="flex h-11 w-11 items-center justify-center rounded-xl text-xl"
                        style={{ backgroundColor: isSelected ? '#1677ff' : hasError ? `${stage.errorColor}18` : '#f8fafc', color: isSelected ? '#fff' : accent }}
                      >
                        {stage.icon}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[11px] uppercase tracking-[0.18em] text-slate-400">
                          Stage {idx + 1}
                        </div>
                        <div className="truncate text-sm font-semibold text-slate-800">{stage.name}</div>
                      </div>
                      <div className="text-right">
                        <div className="text-lg font-semibold" style={{ color: accent }}>{count}</div>
                        <div className="text-[11px] text-slate-400">异常</div>
                      </div>
                    </button>
                    {idx < stages.length - 1 && (
                      <div className="h-[2px] w-8 flex-none rounded-full bg-slate-300" />
                    )}
                  </div>
                );
              })}
          </div>

          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {SQL_LIFECYCLE_STAGES
              .filter(stage => stage.stage !== 'UNKNOWN')
              .map(stage => {
                const count = getStageCount(stage.stage);
                const isSelected = selectedStage === stage.stage;
                const hasError = count > 0;
                const accent = isSelected ? '#1677ff' : hasError ? stage.errorColor : '#94a3b8';

                return (
                  <button
                    key={`${stage.stage}-summary`}
                    type="button"
                    onClick={() => handleStageClick(stage.stage)}
                    className="rounded-2xl border p-4 text-left transition-all duration-200 hover:-translate-y-0.5"
                    style={{
                      borderColor: isSelected ? '#1677ff' : hasError ? `${stage.errorColor}55` : '#e2e8f0',
                      background: isSelected ? 'linear-gradient(135deg, rgba(22,119,255,0.10), rgba(255,255,255,0.96))' : '#fff',
                      boxShadow: isSelected ? '0 12px 26px rgba(22,119,255,0.14)' : '0 2px 10px rgba(15,23,42,0.05)',
                    }}
                  >
                    <div className="mb-3 flex items-start justify-between gap-3">
                      <div>
                        <div className="mb-1 text-xs uppercase tracking-[0.18em] text-slate-400">{stage.stage}</div>
                        <div className="text-base font-semibold text-slate-800">{stage.name}</div>
                      </div>
                      <Badge count={count} overflowCount={999} style={{ backgroundColor: accent }} />
                    </div>
                    <p className="mb-3 min-h-[40px] text-xs leading-5 text-slate-500">{stage.description}</p>
                    <div className="flex items-center justify-between text-xs">
                      <span style={{ color: accent }}>{hasError ? '存在异常' : '当前无异常'}</span>
                      <span className="text-slate-400">{isSelected ? '再次点击取消筛选' : '点击查看该阶段'}</span>
                    </div>
                  </button>
                );
              })}
          </div>
        </div>
      </Card>

      {/* 异常类型分布 */}
      <Card className="mb-6 shadow-sm border-0 bg-white" title={
        <span className="text-base font-semibold text-gray-700">
          {selectedStage ? `🎯 ${getStageName(selectedStage)} - 异常类型分布` : '🎯 异常类型分布'}
          {selectedStage && (
            <Button type="link" size="small" onClick={() => setSelectedStage(null)} className="ml-2">
              清除筛选
            </Button>
          )}
        </span>
      }>
        <div className="flex flex-wrap gap-2">
          {(() => {
            // 如果选中了阶段，则筛选该阶段的异常类型
            const filteredStats = selectedStage
              ? stats.filter(s => {
                  const config = EXCEPTION_TYPE_CONFIG[s.exception_type];
                  return config?.stage === selectedStage;
                })
              : stats;
            return filteredStats.slice(0, 15).map(stat => {
              const config = EXCEPTION_TYPE_CONFIG[stat.exception_type] || {
                label: stat.exception_type,
                color: '#8c8c8c',
                icon: <BugOutlined />
              };
              const isSelected = typeFilter === stat.exception_type;
              return (
                <div
                  key={stat.exception_type}
                  className={`
                    flex items-center gap-2 px-3 py-1.5 rounded-lg cursor-pointer
                    transition-all duration-200
                    ${isSelected ? 'ring-2 ring-offset-1' : 'hover:shadow-sm'}
                  `}
                  style={{
                    backgroundColor: isSelected ? `${config.color}20` : `${config.color}08`,
                    border: `1px solid ${isSelected ? config.color : `${config.color}30`}`
                  }}
                  onClick={() => {
                    setTypeFilter(typeFilter === stat.exception_type ? undefined : stat.exception_type);
                    setPage(1);
                  }}
                >
                  <span style={{ color: config.color, fontSize: 12 }}>{config.icon}</span>
                  <span className="text-xs font-medium" style={{ color: config.color }}>
                    {config.label}
                  </span>
                  <Badge
                    count={stat.count}
                    size="small"
                    style={{
                      backgroundColor: stat.severity === 'HIGH' ? '#f5222d' : stat.severity === 'MEDIUM' ? '#fa8c16' : '#1890ff',
                      fontSize: 10
                    }}
                  />
                </div>
              );
            });
          })()}
        </div>
      </Card>

      {/* 筛选栏 */}
      <Card className="mb-4 shadow-sm border-0 bg-white">
        <div className="flex items-center gap-4">
          <Search
            placeholder="🔍 搜索 Session ID / SQL ID / SQL Content..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            onSearch={(val: string) => { setSearch(val); setPage(1); }}
            allowClear
            className="w-80"
          />
          <Select
            placeholder="筛选类型"
            allowClear
            value={typeFilter}
            style={{ width: 150 }}
            onChange={val => { setTypeFilter(val); setPage(1); }}
            options={stats.map(s => ({
              label: EXCEPTION_TYPE_CONFIG[s.exception_type]?.label || s.exception_type,
              value: s.exception_type
            }))}
          />
          <Button onClick={fetchExceptions} icon={<SyncOutlined spin={loading} />} loading={loading || rescanning} disabled={rescanning}>
            刷新
          </Button>
          {typeFilter && (
            <Button type="link" onClick={() => setTypeFilter(undefined)}>
              清除筛选
            </Button>
          )}
        </div>
      </Card>

      {/* 异常列表 */}
      <Card className="shadow-sm border-0 bg-white" title="异常任务明细" extra={
        <span className="text-gray-500 text-sm">共 {total} 条异常</span>
      }>
        <Spin spinning={loading}>
          <Table
            className="[&_.ant-table-thead_th]:whitespace-nowrap [&_.ant-table-cell]:align-top"
            columns={columns}
            dataSource={exceptions}
            rowKey="id"
            scroll={{ x: 2120 }}
            pagination={{
              current: page,
              pageSize: limit,
              total,
              showSizeChanger: true,
              showQuickJumper: true,
              pageSizeOptions: ['10', '20', '50', '100'],
              showTotal: (t) => `共 ${t} 条`,
              onChange: (p, l) => { setPage(p); setLimit(l); },
            }}
            onRow={(record) => ({
              onClick: () => navigate(`/exceptions/${record.id}`),
              className: 'cursor-pointer hover:bg-blue-50 transition-colors',
            })}
            rowClassName="transition-colors"
          />
        </Spin>
      </Card>
    </div>
  );
}
