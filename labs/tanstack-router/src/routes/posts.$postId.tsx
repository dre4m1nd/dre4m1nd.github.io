import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/posts/$postId')({
  loader: async ({ params }) => {
    const start = performance.now()
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 60)
    await promise
    return { id: params.postId, title: `Post ${params.postId}`, ms: Math.round(performance.now() - start) }
  },
  component: PostDetail,
})

function PostDetail() {
  const data = Route.useLoaderData()
  const { postId } = Route.useParams()
  return (
    <article id="post-detail">
      <h3 id="post-title">{data.title}</h3>
      <p id="post-param">param={postId}</p>
      <p id="post-loader-ms">child-loader-ms={data.ms}</p>
    </article>
  )
}
