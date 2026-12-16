import type { ReactNode } from 'react'
import { ConfigProvider } from 'antd'

export function Theme({ children }: { children: ReactNode }) {
  return (
    <ConfigProvider theme={{ token: { colorPrimary: '#2f6feb', borderRadius: 8 } }}>
      {children}
    </ConfigProvider>
  )
}
