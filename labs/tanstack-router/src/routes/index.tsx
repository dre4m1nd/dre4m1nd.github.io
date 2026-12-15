import { Link, createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/')({
  component: Home,
})

function Home() {
  return (
    <div>
      <h1 id="home">Home</h1>
      <Link to="/posts/$postId" params={{ postId: '42' }} data-testid="to-post">Post 42</Link>
    </div>
  )
}
