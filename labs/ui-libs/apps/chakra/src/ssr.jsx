import { renderToString } from 'react-dom/server'
import { ChakraProvider, defaultSystem } from '@chakra-ui/react'
import App from './App.jsx'
export function render() { return renderToString(<ChakraProvider value={defaultSystem}><App /></ChakraProvider>) }
