import * as React from 'react'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, TextField, Select, MenuItem, Dialog, DialogTitle, DialogContent, DialogActions } from '@mui/material'

export const act = React.act
function Demo({ initialOpen = false }) {
  const [open, setOpen] = useState(initialOpen)
  const [count, setCount] = useState(0)
  return (
    <div>
      <Button id="save" onClick={() => setCount(c => c + 1)}>保存</Button>
      <span id="clicks">{count}</span>
      <Button id="open" onClick={() => setOpen(true)}>打开弹窗</Button>
      <Select defaultValue="北京">
        <MenuItem value="北京">北京</MenuItem>
        <MenuItem value="上海">上海</MenuItem>
      </Select>
      <Dialog open={open} onClose={() => setOpen(false)}>
        <DialogTitle>确认删除</DialogTitle>
        <DialogContent>
          <TextField label="备注" />
          <p>确定要删除这条记录吗？</p>
        </DialogContent>
        <DialogActions>
          <Button id="cancel" onClick={() => setOpen(false)}>取消</Button>
        </DialogActions>
      </Dialog>
    </div>
  )
}
export function mountA11y(el, initialOpen = false) {
  const root = createRoot(el)
  root.render(<Demo initialOpen={initialOpen} />)
  return () => root.unmount()
}
