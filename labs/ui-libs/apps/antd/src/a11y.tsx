import * as React from 'react'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Input, Select, Modal } from 'antd'

export const act = React.act

function Demo({ initialOpen = false }: { initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen)
  const [count, setCount] = useState(0)
  return (
    <div>
      <Button id="save" onClick={() => setCount((c) => c + 1)}>保存</Button>
      <span id="clicks">{count}</span>
      <Button id="open" onClick={() => setOpen(true)}>打开弹窗</Button>
      <Select
        defaultValue="北京"
        options={[{ value: '北京', label: '北京' }, { value: '上海', label: '上海' }]}
      />
      <Modal
        open={open}
        title="确认删除"
        onCancel={() => setOpen(false)}
        footer={<Button id="cancel" onClick={() => setOpen(false)}>取消</Button>}
      >
        <Input placeholder="备注" />
        <p>确定要删除这条记录吗？</p>
      </Modal>
    </div>
  )
}

export function mountA11y(el: HTMLElement, initialOpen = false): () => void {
  const root = createRoot(el)
  root.render(<Demo initialOpen={initialOpen} />)
  return () => root.unmount()
}
