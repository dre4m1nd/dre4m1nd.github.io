import { useState } from 'react'
import { Button, TextInput, Select, Table, Modal } from '@mantine/core'

interface Row {
  name: string
  role: string
}

const rows: Row[] = [
  { name: 'Ada', role: '管理员' },
  { name: 'Lin', role: '编辑' },
  { name: 'Bo', role: '访客' },
]

export default function App() {
  const [email, setEmail] = useState('')
  const [city, setCity] = useState<string | null>('北京')
  const [open, setOpen] = useState(true)
  return (
    <div>
      <Button>保存</Button>
      <TextInput label="邮箱" value={email} onChange={(e) => setEmail(e.currentTarget.value)} />
      <Select data={['北京', '上海', '广州']} value={city} onChange={setCity} />
      <Table>
        <Table.Thead>
          <Table.Tr><Table.Th>姓名</Table.Th><Table.Th>角色</Table.Th></Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r) => (
            <Table.Tr key={r.name}><Table.Td>{r.name}</Table.Td><Table.Td>{r.role}</Table.Td></Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <Modal opened={open} onClose={() => setOpen(false)} title="确认删除">
        确定要删除这条记录吗？
      </Modal>
    </div>
  )
}
