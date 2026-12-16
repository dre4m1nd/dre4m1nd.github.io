import { renderToString } from 'react-dom/server'
import { MantineProvider } from '@mantine/core'
import App from './App'

export function render(): string {
  return renderToString(
    <MantineProvider>
      <App />
    </MantineProvider>,
  )
}
