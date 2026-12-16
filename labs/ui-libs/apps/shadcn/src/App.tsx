import { useState } from 'react'
import { Button } from './components/ui/button'
import { Input } from './components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './components/ui/table'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from './components/ui/dialog'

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
      <Button>保存</Button>
      <Input placeholder="邮箱" value={email} onChange={(e) => setEmail(e.target.value)} />
      <Select value={city} onValueChange={setCity}>
        <SelectTrigger><SelectValue placeholder="城市" /></SelectTrigger>
        <SelectContent>
          <SelectItem value="北京">北京</SelectItem>
          <SelectItem value="上海">上海</SelectItem>
          <SelectItem value="广州">广州</SelectItem>
        </SelectContent>
      </Select>
      <Table>
        <TableHeader>
          <TableRow><TableHead>姓名</TableHead><TableHead>角色</TableHead></TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.name}><TableCell>{r.name}</TableCell><TableCell>{r.role}</TableCell></TableRow>
          ))}
        </TableBody>
      </Table>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>确认删除</DialogTitle></DialogHeader>
          <p className="text-sm">确定要删除这条记录吗？</p>
          <DialogFooter>
            <Button onClick={() => setOpen(false)}>取消</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
