import { Link, getRouteApi } from '@tanstack/react-router'

// 作用：合法用法样本，验证生成的路由树能推出 to / params / search / loaderData 的类型
export function ValidLinks() {
  return (
    <>
      <Link to="/">Home</Link>
      <Link to="/posts" search={{ page: 2, sort: 'price' }}>Posts</Link>
      <Link to="/posts/$postId" params={{ postId: '42' }}>Post</Link>
      <Link to="/files/$" params={{ _splat: 'a/b.txt' }}>File</Link>
    </>
  )
}

const postRoute = getRouteApi('/posts/$postId')

// 作用：从路由 API 取出的 params 和 loaderData 都有精确类型
export function ValidPostRead() {
  const params = postRoute.useParams()
  const data = postRoute.useLoaderData()
  const postId: string = params.postId
  const title: string = data.title
  return <p>{postId} / {title}</p>
}
