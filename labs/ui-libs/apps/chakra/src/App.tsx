import { useState } from 'react'
import { Button, Input, Select, Table, Dialog, createListCollection } from '@chakra-ui/react'

interface Row {
  name: string
  role: string
}

const cities = createListCollection({
  items: [
    { label: '北京', value: '北京' },
    { label: '上海', value: '上海' },
    { label: '广州', value: '广州' },
  ],
})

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
      <Input placeholder="邮箱" value={email} onChange={(e) => setEmail(e.target.value)} />
      <Select.Root collection={cities} value={city ? [city] : []} onValueChange={(e) => setCity(e.value[0] ?? null)}>
        <Select.HiddenSelect />
        <Select.Control>
          <Select.Trigger>
            <Select.ValueText placeholder="城市" />
          </Select.Trigger>
          <Select.IndicatorGroup>
            <Select.Indicator />
          </Select.IndicatorGroup>
        </Select.Control>
        <Select.Positioner>
          <Select.Content>
            {cities.items.map((item) => (
              <Select.Item item={item} key={item.value}>
                {item.label}
                <Select.ItemIndicator />
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Positioner>
      </Select.Root>
      <Table.Root>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeader>姓名</Table.ColumnHeader>
            <Table.ColumnHeader>角色</Table.ColumnHeader>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map((r) => (
            <Table.Row key={r.name}>
              <Table.Cell>{r.name}</Table.Cell>
              <Table.Cell>{r.role}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
      <Dialog.Root open={open} onOpenChange={(e) => setOpen(e.open)}>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>确认删除</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>确定要删除这条记录吗？</Dialog.Body>
            <Dialog.Footer>
              <Button onClick={() => setOpen(false)}>取消</Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Dialog.Root>
    </div>
  )
}
