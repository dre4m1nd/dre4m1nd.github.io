import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/files/$')({
  component: FilesSplat,
})

function FilesSplat() {
  const params = Route.useParams()
  return <p id="files-splat">splat={params._splat}</p>
}
