import { useState, useEffect } from 'react';
import { Row, Col, Card, Statistic, Spin } from 'antd';
import { api, ExceptionStats } from '../api/client';

const SLOW_TASK_TYPES = new Set(['TASK_TIMEOUT', 'LOCK_TIMEOUT']);
const NON_FAILURE_TYPES = new Set<string>();

export default function Dashboard() {
  const [stats, setStats] = useState<ExceptionStats[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchStats();
  }, []);

  const fetchStats = async () => {
    try {
      const res = await api.getStats();
      if (res.data.success) {
        setStats(res.data.data);
      }
    } catch (e) {
      console.error('Failed to fetch stats:', e);
    } finally {
      setLoading(false);
    }
  };

  const failedTaskCount = stats
    .filter(s => !SLOW_TASK_TYPES.has(s.exception_type) && !NON_FAILURE_TYPES.has(s.exception_type))
    .reduce((sum, s) => sum + s.count, 0);
  const slowTaskCount = stats
    .filter(s => SLOW_TASK_TYPES.has(s.exception_type))
    .reduce((sum, s) => sum + s.count, 0);

  return (
    <Spin spinning={loading}>
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={12}>
          <Card className="h-full border-0 shadow-md bg-gradient-to-br from-rose-500 via-red-500 to-red-600">
            <Statistic
              title={<span className="text-red-100 text-xs tracking-wide">失败任务数</span>}
              value={failedTaskCount}
              valueStyle={{ color: '#fff', fontSize: 30, fontWeight: 600 }}
            />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card className="h-full border-0 shadow-md bg-gradient-to-br from-amber-400 via-orange-400 to-orange-500">
            <Statistic
              title={<span className="text-orange-50 text-xs tracking-wide">慢任务数</span>}
              value={slowTaskCount}
              valueStyle={{ color: '#fff', fontSize: 30, fontWeight: 600 }}
            />
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]} className="mt-4">
        {stats.map(stat => (
          <Col xs={24} sm={12} lg={6} key={stat.exception_type}>
            <Card size="small">
              <Statistic
                title={stat.exception_type}
                value={stat.count}
                valueStyle={{
                  color: stat.severity === 'HIGH' ? '#cf1322' :
                         stat.severity === 'MEDIUM' ? '#fa8c16' : '#3f8600'
                }}
              />
            </Card>
          </Col>
        ))}
      </Row>
    </Spin>
  );
}
