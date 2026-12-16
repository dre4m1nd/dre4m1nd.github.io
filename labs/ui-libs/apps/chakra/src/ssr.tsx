import { renderToString } from 'react-dom/server'
import { ChakraProvider, defaultSystem } from '@chakra-ui/react'
import App from './App'

export function render(): string {
  return renderToString(
    <ChakraProvider value={defaultSystem}>
      <App />
    </ChakraProvider>,
  )
}
