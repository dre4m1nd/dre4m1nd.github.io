import { useState } from 'react'
import { Button, Input, Select, Table, Modal, ConfigProvider } from 'antd'

const rows = [
  { name: 'Ada', role: '管理员' },
  { name: 'Lin', role: '编辑' },
  { name: 'Bo', role: '访客' },
]

export default function App() {
  const [email, setEmail] = useState('')
  const [city, setCity] = useState('北京')
  const [open, setOpen] = useState(true)
  return (
    <ConfigProvider>
      <div>
        <Button type="primary">保存</Button>
        <Input placeholder="邮箱" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Select
          value={city}
          onChange={setCity}
          options={[{ value: '北京', label: '北京' }, { value: '上海', label: '上海' }, { value: '广州', label: '广州' }]}
        />
        <Table
          columns={[{ title: '姓名', dataIndex: 'name', key: 'name' }, { title: '角色', dataIndex: 'role', key: 'role' }]}
          dataSource={rows}
          rowKey="name"
          pagination={false}
        />
        <Modal open={open} title="确认删除" onOk={() => setOpen(false)} onCancel={() => setOpen(false)}>
          确定要删除这条记录吗？
        </Modal>
      </div>
    </ConfigProvider>
  )
}
