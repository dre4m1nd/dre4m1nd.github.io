import type { ReactNode } from 'react'
import { MantineProvider } from '@mantine/core'

export function Theme({ children }: { children: ReactNode }) {
  return <MantineProvider theme={{ primaryColor: 'blue', defaultRadius: 'md' }}>{children}</MantineProvider>
}
