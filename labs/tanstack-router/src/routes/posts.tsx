import { Outlet, createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

const postsSearchSchema = z.object({
  // 作用：非法值回退到默认，而不是让整页报错
  page: z.number().catch(1).default(1),
  sort: z.enum(['newest', 'oldest', 'price']).catch('newest').default('newest'),
})

export const Route = createFileRoute('/posts')({
  // 作用：URL 上的 search 先过 Zod，组件里拿到的 search 一定符合 schema 类型
  validateSearch: postsSearchSchema,
  loader: async () => {
    const start = performance.now()
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 60)
    await promise
    return { section: 'posts', loadedAt: Date.now(), ms: Math.round(performance.now() - start) }
  },
  component: PostsLayout,
})

function PostsLayout() {
  const data = Route.useLoaderData()
  const search = Route.useSearch()
  return (
    <section id="posts-layout">
      <h2 id="posts-layout-title">Posts layout ({data.section})</h2>
      <p id="posts-loaded-at">{data.loadedAt}</p>
      <p id="posts-loader-ms">parent-loader-ms={data.ms}</p>
      <p id="posts-search">page={search.page}, sort={search.sort}</p>
      <Outlet />
    </section>
  )
}
