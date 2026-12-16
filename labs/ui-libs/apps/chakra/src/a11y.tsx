import * as React from 'react'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChakraProvider, defaultSystem, Button, Input, Select, Dialog, createListCollection } from '@chakra-ui/react'

export const act = React.act

const cities = createListCollection({
  items: [
    { label: '北京', value: '北京' },
    { label: '上海', value: '上海' },
  ],
})

function Demo({ initialOpen = false }: { initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen)
  const [count, setCount] = useState(0)
  const [city, setCity] = useState<string | null>('北京')
  return (
    <ChakraProvider value={defaultSystem}>
      <div>
        <Button id="save" onClick={() => setCount((c) => c + 1)}>保存</Button>
        <span id="clicks">{count}</span>
        <Button id="open" onClick={() => setOpen(true)}>打开弹窗</Button>
        <Select.Root collection={cities} value={city ? [city] : []} onValueChange={(e) => setCity(e.value[0] ?? null)}>
          <Select.HiddenSelect />
          <Select.Control>
            <Select.Trigger><Select.ValueText placeholder="城市" /></Select.Trigger>
            <Select.IndicatorGroup><Select.Indicator /></Select.IndicatorGroup>
          </Select.Control>
          <Select.Positioner>
            <Select.Content>
              {cities.items.map((item) => (
                <Select.Item item={item} key={item.value}>{item.label}<Select.ItemIndicator /></Select.Item>
              ))}
            </Select.Content>
          </Select.Positioner>
        </Select.Root>
        <Dialog.Root open={open} onOpenChange={(e) => setOpen(e.open)}>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content>
              <Dialog.Header><Dialog.Title>确认删除</Dialog.Title></Dialog.Header>
              <Dialog.Body>
                <Input placeholder="备注" />
                <p>确定要删除这条记录吗？</p>
              </Dialog.Body>
              <Dialog.Footer>
                <Button id="cancel" onClick={() => setOpen(false)}>取消</Button>
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Positioner>
        </Dialog.Root>
      </div>
    </ChakraProvider>
  )
}

export function mountA11y(el: HTMLElement, initialOpen = false): () => void {
  const root = createRoot(el)
  root.render(<Demo initialOpen={initialOpen} />)
  return () => root.unmount()
}
