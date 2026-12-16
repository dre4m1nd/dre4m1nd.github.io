import { renderToString } from 'react-dom/server'
import { MantineProvider } from '@mantine/core'
import App from './App.jsx'
export function render() { return renderToString(<MantineProvider><App /></MantineProvider>) }
