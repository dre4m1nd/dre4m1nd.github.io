import * as React from 'react'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from './components/ui/button'
import { Input } from './components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './components/ui/select'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from './components/ui/dialog'

export const act = React.act

function Demo({ initialOpen = false }: { initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen)
  const [count, setCount] = useState(0)
  const [city, setCity] = useState('北京')
  return (
    <div>
      <Button id="save" onClick={() => setCount((c) => c + 1)}>保存</Button>
      <span id="clicks">{count}</span>
      <Button id="open" onClick={() => setOpen(true)}>打开弹窗</Button>
      <Select value={city} onValueChange={setCity}>
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="北京">北京</SelectItem>
          <SelectItem value="上海">上海</SelectItem>
        </SelectContent>
      </Select>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>确认删除</DialogTitle></DialogHeader>
          <Input placeholder="备注" />
          <p>确定要删除这条记录吗？</p>
          <DialogFooter>
            <Button id="cancel" onClick={() => setOpen(false)}>取消</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export function mountA11y(el: HTMLElement, initialOpen = false): () => void {
  const root = createRoot(el)
  root.render(<Demo initialOpen={initialOpen} />)
  return () => root.unmount()
}
