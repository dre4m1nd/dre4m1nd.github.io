import { useState } from 'react'
import {
  Button, TextField, Select, MenuItem, Table, TableHead, TableBody, TableRow, TableCell,
  Dialog, DialogTitle, DialogContent, DialogActions,
} from '@mui/material'
import type { SelectChangeEvent } from '@mui/material/Select'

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
  const [city, setCity] = useState('北京')
  const [open, setOpen] = useState(true)
  return (
    <div>
      <Button variant="contained">保存</Button>
      <TextField label="邮箱" value={email} onChange={(e) => setEmail(e.target.value)} />
      <Select value={city} onChange={(e: SelectChangeEvent) => setCity(e.target.value)}>
        <MenuItem value="北京">北京</MenuItem>
        <MenuItem value="上海">上海</MenuItem>
        <MenuItem value="广州">广州</MenuItem>
      </Select>
      <Table>
        <TableHead>
          <TableRow><TableCell>姓名</TableCell><TableCell>角色</TableCell></TableRow>
        </TableHead>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.name}><TableCell>{r.name}</TableCell><TableCell>{r.role}</TableCell></TableRow>
          ))}
        </TableBody>
      </Table>
      <Dialog open={open} onClose={() => setOpen(false)}>
        <DialogTitle>确认删除</DialogTitle>
        <DialogContent>
          <p>确定要删除这条记录吗？</p>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>取消</Button>
        </DialogActions>
      </Dialog>
    </div>
  )
}
