// React 19.3.1 + React Router 8.5.4 + jsdom：路由、嵌套路由、loader、hydrate 实验
// 运行：node routing-lab.js

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});

global.window = dom.window;
global.document = dom.window.document;
global.navigator = dom.window.navigator;
global.HTMLElement = dom.window.HTMLElement;
global.IS_REACT_ACT_ENVIRONMENT = true;

const React = require('react');
const { act, useState } = React;
const { createRoot, hydrateRoot } = require('react-dom/client');
const { renderToString } = require('react-dom/server');
const {
  createMemoryRouter,
  RouterProvider,
  Outlet,
  useLoaderData,
  useNavigation,
  useParams,
  useRouteError,
} = require('react-router');

const h = React.createElement;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const now = () => performance.now();


function container(id) {
  const el = document.createElement('div');
  el.id = id;
  document.body.appendChild(el);
  return el;
}

async function main() {
  // ── 1. 路由、嵌套路由、params、index、Outlet、导航 pending ──
  function RootLayout() {
    const navigation = useNavigation();
    return h('div', { id: 'root-layout' },
      h('span', { id: 'nav-state' }, navigation.state),
      h(Outlet));
  }

  function Home() {
    return h('p', { id: 'home' }, 'Home');
  }

  function UsersLayout() {
    return h('section', { id: 'users-layout' },
      h('h2', null, 'Users layout'),
      h(Outlet));
  }

  function UsersIndex() {
    return h('p', { id: 'users-index' }, 'Users index');
  }

  function UserDetail() {
    const { id } = useParams();
    const data = useLoaderData();
    return h('p', { id: 'user-detail' }, `${data.name} (params id=${id})`);
  }

  function NotFound() {
    return h('p', { id: 'not-found' }, 'Not Found');
  }

  let detailLoaderCalls = 0;
  const router = createMemoryRouter([
    {
      path: '/',
      Component: RootLayout,
      children: [
        { index: true, Component: Home },
        {
          path: 'users',
          Component: UsersLayout,
          children: [
            { index: true, Component: UsersIndex },
            {
              path: ':id',
              Component: UserDetail,
              loader: async ({ params }) => {
                detailLoaderCalls += 1;
                await sleep(40);
                return { name: params.id === 'ada' ? 'Ada' : params.id };
              },
            },
          ],
        },
        { path: '*', Component: NotFound },
      ],
    },
  ], { initialEntries: ['/users'] });

  const routingRoot = createRoot(container('routing-root'));
  await act(async () => {
    routingRoot.render(h(RouterProvider, { router }));
    await sleep(0);
  });

  const rootLayoutNode = document.getElementById('root-layout');
  const usersLayoutNode = document.getElementById('users-layout');
  const initialIndex = document.getElementById('users-index')?.textContent;
  const initialNav = document.getElementById('nav-state')?.textContent;

  let navPromise;
  await act(async () => {
    navPromise = router.navigate('/users/ada');
    await sleep(10);
  });
  const duringNavState = document.getElementById('nav-state')?.textContent;
  const duringNavOldContent = document.getElementById('users-index')?.textContent ?? '(gone)';
  await act(async () => {
    await navPromise;
    await sleep(0);
  });

  const detail = document.getElementById('user-detail')?.textContent;
  const afterNavState = document.getElementById('nav-state')?.textContent;
  const sameRootLayout = document.getElementById('root-layout') === rootLayoutNode;
  const sameUsersLayout = document.getElementById('users-layout') === usersLayoutNode;

  console.log('== 路由与嵌套路由 ==');
  console.log(`/users -> index: ${initialIndex}, nav: ${initialNav}`);
  console.log(`导航中 -> nav: ${duringNavState}, 旧页面仍可见: ${duringNavOldContent}`);
  console.log(`/users/ada -> ${detail}, nav: ${afterNavState}`);
  console.log(`父布局 DOM 复用: ${sameUsersLayout}, 根布局 DOM 复用: ${sameRootLayout}`);
  console.log(`detail loader 次数: ${detailLoaderCalls}`);

  await act(async () => {
    await router.navigate('/missing');
    await sleep(0);
  });
  console.log(`/missing -> ${document.getElementById('not-found')?.textContent}`);
  await act(async () => routingRoot.unmount());

  // ── 2. 父子 loader 并行 ──
  const events = [];
  const t0 = now();
  const mark = name => events.push({ name, at: Math.round(now() - t0) });
  let parentRenders = 0;
  let childRenders = 0;

  function ReportLayout() {
    parentRenders += 1;
    const data = useLoaderData();
    return h('div', { id: 'report' },
      h('span', { id: 'report-parent' }, data),
      h(Outlet));
  }

  function ReportIndex() {
    childRenders += 1;
    const data = useLoaderData();
    return h('span', { id: 'report-child' }, data);
  }

  const parallelRouter = createMemoryRouter([
    {
      path: '/report',
      Component: ReportLayout,
      loader: async () => {
        mark('parent:start');
        await sleep(60);
        mark('parent:end');
        return 'parent-data';
      },
      children: [
        {
          index: true,
          Component: ReportIndex,
          loader: async () => {
            mark('child:start');
            await sleep(60);
            mark('child:end');
            return 'child-data';
          },
        },
      ],
    },
  ], { initialEntries: ['/report'] });

  // createMemoryRouter 已经自动开始首次初始化，这里等 loader 全部完成再挂载，避免没有 HydrateFallback 的空窗
  const deadline = now() + 1000;
  while (!parallelRouter.state.initialized) {
    if (now() > deadline) throw new Error('router initialize timeout');
    await sleep(1);
  }
  const totalMs = Math.round(now() - t0);
  const parallelRoot = createRoot(container('parallel-root'));
  await act(async () => {
    parallelRoot.render(h(RouterProvider, { router: parallelRouter }));
    await sleep(0);
  });

  console.log('\n== 父子 loader 并行 ==');
  console.log(`事件顺序: ${events.map(e => `${e.name}@${e.at}ms`).join(' -> ')}`);
  console.log(`总耗时: ${totalMs}ms（串行约 120ms）`);
  console.log(`首次可见内容: ${document.getElementById('report-parent')?.textContent} + ${document.getElementById('report-child')?.textContent}`);
  console.log(`父组件渲染次数: ${parentRenders}, 子组件渲染次数: ${childRenders}`);
  await act(async () => parallelRoot.unmount());

  // ── 3. loader 抛错由 ErrorBoundary 接住 ──
  function BoomError() {
    const error = useRouteError();
    return h('p', { id: 'boom-error' }, error instanceof Error ? error.message : 'unknown');
  }

  const errorRouter = createMemoryRouter([
    {
      path: '/',
      Component: () => h('p', null, 'ok'),
      loader: () => {
        throw new Error('loader failed');
      },
      ErrorBoundary: BoomError,
    },
  ], { initialEntries: ['/'] });

  const errorRoot = createRoot(container('error-root'));
  await act(async () => {
    errorRoot.render(h(RouterProvider, { router: errorRouter }));
    await sleep(0);
  });
  console.log('\n== loader 抛错 ==');
  console.log(`ErrorBoundary 内容: ${document.getElementById('boom-error')?.textContent}`);
  await act(async () => errorRoot.unmount());

  // ── 4. hydrateRoot：接管 SSR HTML，复用 DOM 节点 ──
  function Counter() {
    const [count, setCount] = useState(0);
    return h('button', {
      id: 'hydrate-btn',
      onClick: () => setCount(value => value + 1),
    }, `count: ${count}`);
  }

  const serverHtml = renderToString(h(Counter));
  const hydrateContainer = container('hydrate-root');
  hydrateContainer.innerHTML = serverHtml;
  const buttonBefore = hydrateContainer.querySelector('#hydrate-btn');

  // hydrate 前：HTML 是静态的，点击没有任何 React 事件
  buttonBefore.click();
  const beforeHydrate = buttonBefore.textContent;

  await act(async () => {
    hydrateRoot(hydrateContainer, h(Counter));
    await sleep(0);
  });

  const sameButton = hydrateContainer.querySelector('#hydrate-btn') === buttonBefore;
  await act(async () => {
    buttonBefore.click();
    await sleep(0);
  });
  const afterHydrate = buttonBefore.textContent;

  console.log('\n== hydrateRoot ==');
  console.log(`SSR HTML: ${serverHtml}`);
  console.log(`hydrate 前点击: ${beforeHydrate}`);
  console.log(`hydrate 后点击: ${afterHydrate}`);
  console.log(`按钮 DOM 节点复用: ${sameButton}`);

  // ── 5. hydrate 失配：服务端与客户端首屏不一致 ──
  function ServerVersion() {
    return h('p', { id: 'mismatch' }, 'server');
  }
  function ClientVersion() {
    return h('p', { id: 'mismatch' }, 'client');
  }

  const mismatchServerHtml = renderToString(h(ServerVersion));
  const mismatchContainer = container('mismatch-root');
  mismatchContainer.innerHTML = mismatchServerHtml;
  const recoverable = [];
  const consoleErrors = [];
  const originalError = console.error;
  console.error = (...args) => {
    consoleErrors.push(args.map(String).join(' ').slice(0, 120));
  };
  await act(async () => {
    hydrateRoot(mismatchContainer, h(ClientVersion), {
      onRecoverableError: error => recoverable.push(error.message),
    });
    await sleep(0);
  });
  console.error = originalError;

  console.log('\n== hydrate 失配 ==');
  console.log(`服务端 HTML: ${mismatchServerHtml}`);
  console.log(`onRecoverableError 次数: ${recoverable.length}`);
  console.log(`console.error 次数: ${consoleErrors.length}`);
  console.log(`回退后的 DOM: ${mismatchContainer.textContent}`);
  if (recoverable.length) {
    console.log(`recoverable 摘要: ${recoverable[0].slice(0, 100)}`);
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
