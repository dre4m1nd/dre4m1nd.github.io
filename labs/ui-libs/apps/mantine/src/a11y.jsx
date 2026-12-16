import * as React from 'react'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MantineProvider, Button, TextInput, Select, Modal } from '@mantine/core'

export const act = React.act
function Demo({ initialOpen = false }) {
  const [open, setOpen] = useState(initialOpen)
  const [count, setCount] = useState(0)
  return (
    <MantineProvider>
      <div>
        <Button id="save" onClick={() => setCount(c => c + 1)}>保存</Button>
        <span id="clicks">{count}</span>
        <Button id="open" onClick={() => setOpen(true)}>打开弹窗</Button>
        <Select data={['北京', '上海']} defaultValue="北京" />
        <Modal opened={open} onClose={() => setOpen(false)} title="确认删除">
          <TextInput label="备注" />
          <p>确定要删除这条记录吗？</p>
          <Button id="cancel" onClick={() => setOpen(false)}>取消</Button>
        </Modal>
      </div>
    </MantineProvider>
  )
}
export function mountA11y(el, initialOpen = false) {
  const root = createRoot(el)
  root.render(<Demo initialOpen={initialOpen} />)
  return () => root.unmount()
}
