import { Link, getRouteApi } from '@tanstack/react-router'

// 作用：刻意的类型错误样本，单独用 tsconfig.type-errors.json 跑 tsc 看报错
export function BadLinks() {
  return (
    <>
      {/* 1) 路径不存在 */}
      <Link to="/postz" />
      {/* 2) 动态路由缺 params */}
      <Link to="/posts/$postId" />
      {/* 3) params 值类型错误 */}
      <Link to="/posts/$postId" params={{ postId: 123 }} />
      {/* 4) search 不符合 validateSearch 的 schema */}
      <Link to="/posts" search={{ page: 'two', sort: 'newest' }} />
    </>
  )
}

const postRoute = getRouteApi('/posts/$postId')

// 5) /posts/$postId 的 params 里没有 page 字段
export function BadParamsRead() {
  const params = postRoute.useParams()
  return <p>{params.page}</p>
}
