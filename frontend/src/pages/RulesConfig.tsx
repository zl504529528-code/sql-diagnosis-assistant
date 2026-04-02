import { useRef, useState, useEffect, type Key } from 'react';
import { Table, Tag, Button, Modal, Form, Input, Select, Radio, Switch, message, Popconfirm, Space } from 'antd';
import { PlusOutlined, DeleteOutlined, EditOutlined, UploadOutlined, DownloadOutlined } from '@ant-design/icons';
import { api, RuleRecord, SQLStageOption, ExceptionTypeOption } from '../api/client';

const { TextArea } = Input;

// 严重程度配置
const SEVERITY_CONFIG: Record<string, { color: string; label: string }> = {
  HIGH: { color: '#f5222d', label: '高' },
  MEDIUM: { color: '#fa8c16', label: '中' },
  LOW: { color: '#1890ff', label: '低' },
};

const RULE_TEMPLATE_HEADERS = ['name', 'title', 'exceptionType', 'sqlStage', 'severity', 'rootCause', 'diagnosisAdvice', 'enabled', 'priority'];
const RULE_TEMPLATE_SAMPLE = [
  'Table not found',
  '表不存在',
  'SEMANTIC_ERROR',
  'SEMANTIC_ANALYSIS',
  'HIGH',
  'SQL 引用了不存在的表或视图。',
  '检查表名、库名和执行环境，确认目标表已创建且可访问。',
  'true',
  '80'
];

function parseCsv(content: string): Record<string, string>[] {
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

  const headers = rows[0].map(header => header.trim());
  return rows
    .slice(1)
    .filter(row => row.some(cell => cell.trim() !== ''))
    .map(row => {
      const record: Record<string, string> = {};
      headers.forEach((header, index) => {
        record[header] = (row[index] ?? '').trim();
      });
      return record;
    });
}

function csvRowsToRules(rows: Record<string, string>[]): Partial<RuleRecord>[] {
  return rows.map(row => ({
    name: row.name,
    title: row.title,
    exceptionType: row.exceptionType,
    sqlStage: row.sqlStage,
    severity: row.severity as RuleRecord['severity'],
    rootCause: row.rootCause,
    diagnosisAdvice: row.diagnosisAdvice,
    enabled: row.enabled ? row.enabled.toLowerCase() !== 'false' : true,
    priority: row.priority ? Number(row.priority) : 0,
  }));
}

export default function RulesConfig() {
  const [rules, setRules] = useState<RuleRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalVisible, setModalVisible] = useState(false);
  const [importModalVisible, setImportModalVisible] = useState(false);
  const [exportModalVisible, setExportModalVisible] = useState(false);
  const [selectedRuleIds, setSelectedRuleIds] = useState<Key[]>([]);
  const [editingRule, setEditingRule] = useState<RuleRecord | null>(null);
  const [stageOptions, setStageOptions] = useState<SQLStageOption[]>([]);
  const [typeOptions, setTypeOptions] = useState<ExceptionTypeOption[]>([]);
  const jsonImportInputRef = useRef<HTMLInputElement | null>(null);
  const csvImportInputRef = useRef<HTMLInputElement | null>(null);
  const [form] = Form.useForm();

  useEffect(() => {
    fetchInitialData();
  }, []);

  const fetchInitialData = async () => {
    setLoading(true);
    try {
      const [rulesRes, stagesRes, typesRes] = await Promise.all([
        api.getRules(),
        api.getRulesStages(),
        api.getRulesTypes(),
      ]);

      if (rulesRes.data.success) {
        setRules(rulesRes.data.data);
      }
      if (stagesRes.data.success) {
        setStageOptions(stagesRes.data.data.filter(stage => stage.value !== 'UNKNOWN'));
      }
      if (typesRes.data.success) {
        setTypeOptions(typesRes.data.data);
      }
    } catch (e) {
      message.error('获取规则配置失败');
    } finally {
      setLoading(false);
    }
  };

  const fetchRules = async () => {
    setLoading(true);
    try {
      const res = await api.getRules();
      if (res.data.success) {
        setRules(res.data.data);
      }
    } catch (e) {
      message.error('获取规则列表失败');
    } finally {
      setLoading(false);
    }
  };

  const handleCreate = () => {
    setEditingRule(null);
    form.resetFields();
    setModalVisible(true);
  };

  const handleEdit = (rule: RuleRecord) => {
    setEditingRule(rule);
    form.setFieldsValue(rule);
    setModalVisible(true);
  };

  const handleDelete = async (id: number) => {
    try {
      const res = await api.deleteRule(id);
      if (res.data.success) {
        message.success('删除成功');
        setSelectedRuleIds(current => current.filter(ruleId => ruleId !== id));
        fetchRules();
      }
    } catch (e) {
      message.error('删除失败');
    }
  };

  const handleBatchDelete = () => {
    if (selectedRuleIds.length === 0) {
      return;
    }

    Modal.confirm({
      title: '批量删除规则',
      content: `确定删除已选中的 ${selectedRuleIds.length} 条规则吗？此操作不可撤销。`,
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          const deleteTargets = selectedRuleIds.map(id => Number(id)).filter(id => Number.isFinite(id));
          const results = await Promise.allSettled(deleteTargets.map(id => api.deleteRule(id)));
          const failedCount = results.filter(result => result.status === 'rejected').length;
          const successCount = deleteTargets.length - failedCount;

          if (successCount > 0) {
            message.success(`已删除 ${successCount} 条规则`);
          }
          if (failedCount > 0) {
            message.warning(`${failedCount} 条规则删除失败`);
          }

          setSelectedRuleIds([]);
          fetchRules();
        } catch (e) {
          message.error('批量删除失败');
        }
      },
    });
  };

  const handleSave = async () => {
    try {
      const values = await form.validateFields();

      const ruleData = {
        name: values.name,
        exceptionType: values.exceptionType,
        sqlStage: values.sqlStage,
        severity: values.severity,
        title: values.title,
        rootCause: values.rootCause,
        diagnosisAdvice: values.diagnosisAdvice,
        enabled: values.enabled ?? true,
        priority: values.priority ?? 0,
      };

      if (editingRule?.id) {
        await api.updateRule(editingRule.id, ruleData);
        message.success('更新成功');
      } else {
        await api.createRule(ruleData);
        message.success('创建成功');
      }

      setModalVisible(false);
      fetchRules();
    } catch (e) {
      message.error('保存失败');
    }
  };

  const handleToggleEnabled = async (rule: RuleRecord) => {
    try {
      await api.updateRule(rule.id!, { enabled: !rule.enabled });
      message.success(rule.enabled ? '已禁用' : '已启用');
      fetchRules();
    } catch (e) {
      message.error('操作失败');
    }
  };

  const handleExport = async () => {
    try {
      const res = await api.exportRules();
      if (res.data.success) {
        const blob = new Blob([JSON.stringify(res.data.data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'rules.json';
        a.click();
        URL.revokeObjectURL(url);
        message.success('导出成功');
      }
    } catch (e) {
      message.error('导出失败');
    }
  };

  const handleDownloadTemplate = () => {
    const csv = [
      RULE_TEMPLATE_HEADERS.join(','),
      RULE_TEMPLATE_SAMPLE.map(value => `"${value.replace(/"/g, '""')}"`).join(','),
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'rules-template.csv';
    a.click();
    URL.revokeObjectURL(url);
    message.success('模板已下载');
  };

  const handleImport = async (file: File) => {
    try {
      const content = await file.text();
      let importedRules: Partial<RuleRecord>[];

      if (file.name.toLowerCase().endsWith('.csv')) {
        importedRules = csvRowsToRules(parseCsv(content));
      } else {
        const parsed = JSON.parse(content);
        importedRules = Array.isArray(parsed) ? parsed : parsed?.rules;
      }

      if (!Array.isArray(importedRules) || importedRules.length === 0) {
        message.error('导入文件格式错误，需为规则数组或符合模板的 CSV');
        return false;
      }

      const res = await api.importRules(importedRules);
      if (res.data.success) {
        message.success(`导入完成: 新增 ${res.data.data.imported} 条，跳过重复 ${res.data.data.skipped} 条`);
        if (res.data.data.errors.length > 0) {
          message.warning(`部分失败: ${res.data.data.errors.join(', ')}`);
        }
        fetchRules();
      }
    } catch (e) {
      message.error('导入失败');
    }
    return false;
  };

  const handleImportFormatSelect = () => {
    setImportModalVisible(true);
  };

  const handleExportCsv = async () => {
    try {
      const res = await api.exportRules();
      if (res.data.success) {
        const csv = [
          RULE_TEMPLATE_HEADERS.join(','),
          ...res.data.data.map(rule => [
            rule.name,
            rule.title,
            rule.exceptionType,
            rule.sqlStage,
            rule.severity,
            rule.rootCause,
            rule.diagnosisAdvice,
            String(rule.enabled),
            String(rule.priority),
          ].map(value => `"${String(value ?? '').replace(/"/g, '""')}"`).join(','))
        ].join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'rules.csv';
        a.click();
        URL.revokeObjectURL(url);
        message.success('导出成功');
      }
    } catch (e) {
      message.error('导出失败');
    }
  };

  const handleExportFormatSelect = () => {
    setExportModalVisible(true);
  };

  const renderFormatOption = (
    title: string,
    description: string,
    primary: boolean,
    onClick: () => void,
  ) => (
    <button
      type="button"
      onClick={onClick}
      className={`w-full rounded-xl border px-4 py-4 text-left transition ${
        primary
          ? 'border-sky-500 bg-sky-50 hover:border-sky-600 hover:bg-sky-100'
          : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
      }`}
    >
      <div className="mb-1 text-base font-semibold text-slate-800">{title}</div>
      <div className="text-sm leading-6 text-slate-500">{description}</div>
    </button>
  );

  const columns = [
    {
      title: 'ID',
      dataIndex: 'id',
      key: 'id',
      width: 80,
      sorter: (a: RuleRecord, b: RuleRecord) => (a.id ?? 0) - (b.id ?? 0),
    },
    {
      title: '优先级',
      dataIndex: 'priority',
      key: 'priority',
      width: 80,
      sorter: (a: RuleRecord, b: RuleRecord) => a.priority - b.priority,
    },
    {
      title: '状态',
      dataIndex: 'enabled',
      key: 'enabled',
      width: 80,
      render: (enabled: boolean, record: RuleRecord) => (
        <Switch
          checked={enabled}
          onChange={() => handleToggleEnabled(record)}
          checkedChildren="启"
          unCheckedChildren="禁"
        />
      ),
    },
    {
      title: '规则名称',
      dataIndex: 'name',
      key: 'name',
      width: 150,
    },
    {
      title: '异常类型',
      dataIndex: 'exceptionType',
      key: 'exceptionType',
      width: 180,
      render: (type: string) => <Tag>{type}</Tag>,
    },
    {
      title: 'SQL阶段',
      dataIndex: 'sqlStage',
      key: 'sqlStage',
      width: 120,
      render: (stage: string) => {
        const found = stageOptions.find(s => s.value === stage);
        return found?.label || stage;
      },
    },
    {
      title: '严重度',
      dataIndex: 'severity',
      key: 'severity',
      width: 80,
      render: (severity: string) => (
        <Tag color={SEVERITY_CONFIG[severity]?.color}>
          {SEVERITY_CONFIG[severity]?.label}
        </Tag>
      ),
    },
    {
      title: '标题',
      dataIndex: 'title',
      key: 'title',
      ellipsis: true,
    },
    {
      title: '故障原因',
      dataIndex: 'rootCause',
      key: 'rootCause',
      ellipsis: true,
    },
    {
      title: '诊断建议',
      dataIndex: 'diagnosisAdvice',
      key: 'diagnosisAdvice',
      ellipsis: true,
    },
    {
      title: '操作',
      key: 'action',
      width: 120,
      render: (_: any, record: RuleRecord) => (
        <Space>
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => handleEdit(record)}
          />
          <Popconfirm
            title="确定删除此规则?"
            onConfirm={() => handleDelete(record.id!)}
            okText="确定"
            cancelText="取消"
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div className="p-6 bg-gradient-to-br from-slate-50 to-slate-100 min-h-screen">
      {/* 标题区 */}
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-800 mb-1">规则配置</h1>
        <p className="text-gray-500 text-sm">规则将通过 SQLite FTS5 关键词检索和向量检索匹配异常信息，标题负责展示，名称与诊断文案共同参与召回。</p>
      </div>

      {/* 操作栏 */}
      <div className="mb-4 flex justify-between items-center">
        <Space>
          <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate}>
            新建规则
          </Button>
          <Button
            danger
            icon={<DeleteOutlined />}
            disabled={selectedRuleIds.length === 0}
            onClick={handleBatchDelete}
          >
            批量删除{selectedRuleIds.length > 0 ? ` (${selectedRuleIds.length})` : ''}
          </Button>
        </Space>
        <Space>
          <Button icon={<UploadOutlined />} onClick={handleImportFormatSelect}>导入</Button>
          <Button icon={<DownloadOutlined />} onClick={handleExportFormatSelect}>导出</Button>
        </Space>
      </div>

      <input
        ref={jsonImportInputRef}
        type="file"
        accept=".json"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) {
            void handleImport(file);
          }
          event.target.value = '';
        }}
      />
      <input
        ref={csvImportInputRef}
        type="file"
        accept=".csv"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) {
            void handleImport(file);
          }
          event.target.value = '';
        }}
      />

      {/* 规则列表 */}
      <div className="bg-white rounded-lg shadow-sm">
        <Table
          rowSelection={{
            selectedRowKeys: selectedRuleIds,
            onChange: setSelectedRuleIds,
          }}
          columns={columns}
          dataSource={rules}
          rowKey="id"
          loading={loading}
          pagination={{
            pageSize: 20,
            showSizeChanger: true,
            showTotal: (total) => `共 ${total} 条规则`,
          }}
        />
      </div>

      <Modal
        title="选择导入格式"
        open={importModalVisible}
        onCancel={() => setImportModalVisible(false)}
        footer={null}
        width={560}
      >
        <div className="pt-2">
          <p className="mb-4 text-sm leading-6 text-slate-500">
            支持导入 JSON 或 CSV 规则文件。CSV 适合批量维护，字段顺序可直接参考模板。
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {renderFormatOption(
              '导入 JSON',
              '适合直接导入系统导出的规则文件或已有 JSON 规则数组。',
              false,
              () => {
                setImportModalVisible(false);
                jsonImportInputRef.current?.click();
              },
            )}
            {renderFormatOption(
              '导入 CSV',
              '适合按表格批量整理规则，再统一导入系统。',
              true,
              () => {
                setImportModalVisible(false);
                csvImportInputRef.current?.click();
              },
            )}
          </div>
          <div className="mt-5 rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-3">
            <div className="text-sm font-medium text-slate-700">需要模板？</div>
            <div className="mt-1 text-sm text-slate-500">
              先下载标准 CSV 模板，再按列填写规则内容后导入。
            </div>
            <Button type="link" className="mt-2 px-0" onClick={handleDownloadTemplate}>
              下载 CSV 模板
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        title="选择导出格式"
        open={exportModalVisible}
        onCancel={() => setExportModalVisible(false)}
        footer={null}
        width={560}
      >
        <div className="pt-2">
          <p className="mb-4 text-sm leading-6 text-slate-500">
            选择要导出的规则文件格式。JSON 适合系统迁移，CSV 适合表格查看和外部整理。
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {renderFormatOption(
              '导出 JSON',
              '保留完整规则结构，适合备份、迁移和再次导入。',
              false,
              () => {
                setExportModalVisible(false);
                void handleExport();
              },
            )}
            {renderFormatOption(
              '导出 CSV',
              '导出为表格格式，便于筛选、编辑和线下校对。',
              true,
              () => {
                setExportModalVisible(false);
                void handleExportCsv();
              },
            )}
          </div>
        </div>
      </Modal>

      {/* 创建/编辑弹窗 */}
      <Modal
        title={editingRule ? '编辑规则' : '新建规则'}
        open={modalVisible}
        onOk={handleSave}
        onCancel={() => setModalVisible(false)}
        width={600}
        okText="保存"
        cancelText="取消"
      >
        <Form form={form} layout="vertical" className="mt-4">
          <Form.Item
            name="name"
            label="规则名称"
            rules={[{ required: true, message: '请输入规则名称' }]}
          >
            <Input placeholder="例如: 表不存在错误" />
          </Form.Item>

          <div className="grid grid-cols-2 gap-4">
            <Form.Item
              name="exceptionType"
              label="异常类型"
              rules={[{ required: true, message: '请选择异常类型' }]}
            >
              <Select
                placeholder="选择异常类型"
                options={typeOptions.map(t => ({ value: t.value, label: t.label }))}
              />
            </Form.Item>

            <Form.Item
              name="sqlStage"
              label="SQL阶段"
              rules={[{ required: true, message: '请选择SQL阶段' }]}
            >
              <Select
                placeholder="选择SQL阶段"
                options={stageOptions.map(s => ({ value: s.value, label: s.label }))}
              />
            </Form.Item>
          </div>

          <Form.Item
            name="severity"
            label="严重程度"
            rules={[{ required: true, message: '请选择严重程度' }]}
          >
            <Radio.Group>
              <Radio.Button value="HIGH">
                <span className="text-red-600">高</span>
              </Radio.Button>
              <Radio.Button value="MEDIUM">
                <span className="text-orange-500">中</span>
              </Radio.Button>
              <Radio.Button value="LOW">
                <span className="text-blue-600">低</span>
              </Radio.Button>
            </Radio.Group>
          </Form.Item>

          <Form.Item
            name="title"
            label="标题"
            rules={[{ required: true, message: '请输入标题' }]}
            extra="标题用于前端展示，建议写成更适合业务人员理解的中文标题。"
          >
            <Input placeholder="例如: 表不存在" />
          </Form.Item>

          <Form.Item
            name="rootCause"
            label="故障原因"
            rules={[{ required: true, message: '请输入故障原因' }]}
          >
            <TextArea rows={3} placeholder="例如: SQL 引用了不存在的表或视图" />
          </Form.Item>

          <Form.Item
            name="diagnosisAdvice"
            label="诊断建议"
            rules={[{ required: true, message: '请输入诊断建议' }]}
            extra="规则名称、标题、故障原因、诊断建议会共同参与关键词与向量检索。"
          >
            <TextArea rows={3} placeholder="例如: 检查表名、库名和执行环境，确认目标表已创建且可访问" />
          </Form.Item>

          <div className="grid grid-cols-2 gap-4">
            <Form.Item name="enabled" label="启用状态" valuePropName="checked">
              <Switch checkedChildren="启用" unCheckedChildren="禁用" />
            </Form.Item>

            <Form.Item name="priority" label="优先级">
              <Input type="number" placeholder="0" min={0} max={100} />
            </Form.Item>
          </div>
        </Form>
      </Modal>
    </div>
  );
}
