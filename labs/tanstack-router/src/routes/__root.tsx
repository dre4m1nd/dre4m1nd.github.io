import { Link, Outlet, createRootRoute } from '@tanstack/react-router'

export const Route = createRootRoute({
  component: RootLayout,
  notFoundComponent: NotFound,
})

function RootLayout() {
  return (
    <div id="root-layout">
      <nav>
        <Link to="/" data-testid="nav-home">Home</Link>
        <Link to="/posts" search={{ page: 1, sort: 'newest' }} data-testid="nav-posts">Posts</Link>
      </nav>
      <Outlet />
    </div>
  )
}

function NotFound() {
  return <p id="not-found">Not Found</p>
}
