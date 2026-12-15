import { Link, createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/posts/')({
  component: PostsIndex,
})

function PostsIndex() {
  return (
    <div id="posts-index">
      <p>Posts index</p>
      <Link to="/posts/$postId" params={{ postId: '42' }} data-testid="to-post-42">Post 42</Link>
    </div>
  )
}
