// React Router 8.5.4 + jsdom：declarative vs data mode 的可观测差异
// 运行：node modes-lab.js

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});

global.window = dom.window;
global.document = dom.window.document;
global.navigator = dom.window.navigator;
global.HTMLElement = dom.window.HTMLElement;
global.FormData = dom.window.FormData;
global.IS_REACT_ACT_ENVIRONMENT = true;

const React = require('react');
const { createRoot } = require('react-dom/client');
const { act, useEffect, useRef, useState } = React;
const h = React.createElement;

const {
  MemoryRouter, Routes, Route, createMemoryRouter, RouterProvider,
  useLoaderData, useRouteError, Form, redirect,
} = require('react-router');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function container(id) {
  const el = document.createElement('div');
  el.id = id;
  document.body.appendChild(el);
  return el;
}

async function main() {
  // ── Declarative：路由只负责匹配，数据在组件里取 ──
  let declarativeRenders = 0;
  let declarativeEffects = 0;

  function DeclarativePage() {
    const [data, setData] = useState(null);
    const renders = useRef(0);
    renders.current += 1;
    declarativeRenders = renders.current;

    useEffect(() => {
      declarativeEffects += 1;
      const id = setTimeout(() => setData('Ada'), 30);
      return () => clearTimeout(id);
    }, []);

    return h('span', { id: 'declarative' }, data ?? 'loading');
  }

  const declRoot = createRoot(container('declarative-root'));
  await act(async () => {
    declRoot.render(h(MemoryRouter, null,
      h(Routes, null,
        h(Route, { path: '*', element: h(DeclarativePage) }))));
  });
  const declInitial = document.getElementById('declarative').textContent;
  await act(async () => { await sleep(60); });
  const declFinal = document.getElementById('declarative').textContent;

  console.log('== Declarative ==');
  console.log(`首次渲染: ${declInitial}`);
  console.log(`60ms 后: ${declFinal}`);
  console.log(`组件渲染次数: ${declarativeRenders}, effect 次数: ${declarativeEffects}`);
  await act(async () => declRoot.unmount());

  // ── Data：loader 在路由渲染前执行 ──
  let loaderCalls = 0;
  let dataRenders = 0;

  function DataPage() {
    dataRenders += 1;
    const data = useLoaderData();
    return h('span', { id: 'data-page' }, data);
  }

  const dataRouter = createMemoryRouter([
    {
      path: '*',
      Component: DataPage,
      loader: async () => {
        loaderCalls += 1;
        return 'Ada';
      },
    },
  ], { initialEntries: ['/'] });

  const dataRoot = createRoot(container('data-root'));
  await act(async () => {
    dataRoot.render(h(RouterProvider, { router: dataRouter }));
    await sleep(0);
  });

  console.log('\n== Data ==');
  console.log(`首次可见内容: ${document.getElementById('data-page')?.textContent ?? '(not rendered)'}`);
  console.log(`loader 次数: ${loaderCalls}, 组件渲染次数: ${dataRenders}`);
  await act(async () => dataRoot.unmount());

  // ── Data：loader 抛错，errorElement 接住 ──
  function ErrorPage() {
    const error = useRouteError();
    return h('span', { id: 'error-page' },
      error instanceof Error ? error.message : 'unknown');
  }

  const errorRouter = createMemoryRouter([
    {
      path: '/',
      Component: () => h('span', null, 'ok'),
      loader: () => { throw new Error('boom'); },
      ErrorBoundary: ErrorPage,
    },
  ], { initialEntries: ['/'] });

  const errorRoot = createRoot(container('error-root'));
  await act(async () => {
    errorRoot.render(h(RouterProvider, { router: errorRouter }));
    await sleep(0);
  });

  console.log('\n== Data ErrorBoundary ==');
  console.log(`错误边界内容: ${document.getElementById('error-page')?.textContent ?? '(not rendered)'}`);
  await act(async () => errorRoot.unmount());

  // ── Data：action + 自动 revalidate ──
  let actionCalls = 0;
  let stored = 'initial';

  function FormPage() {
    const value = useLoaderData();
    return h('div', null,
      h('span', { id: 'form-value' }, value),
      h(Form, { id: 'data-form', method: 'post' },
        h('button', { id: 'save', type: 'submit' }, 'save')));
  }

  const actionRouter = createMemoryRouter([
    {
      path: '/',
      Component: FormPage,
      loader: () => stored,
      action: async () => {
        actionCalls += 1;
        stored = 'updated';
        return null;
      },
    },
  ], { initialEntries: ['/'] });

  const actionRoot = createRoot(container('action-root'));
  await act(async () => {
    actionRoot.render(h(RouterProvider, { router: actionRouter }));
    await sleep(0);
  });

  await act(async () => {
    document.getElementById('data-form').dispatchEvent(
      new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await sleep(20);
  });

  console.log('\n== Data action ==');
  console.log(`action 次数: ${actionCalls}, loader 后内容: ${document.getElementById('form-value')?.textContent ?? '(none)'}`);
  await act(async () => actionRoot.unmount());

  // ── Data：loader redirect ──
  const redirectRouter = createMemoryRouter([
    { path: '/', loader: () => { throw redirect('/login'); } },
    { path: '/login', Component: () => h('span', { id: 'login' }, 'login page') },
  ], { initialEntries: ['/'] });

  const redirectRoot = createRoot(container('redirect-root'));
  await act(async () => {
    redirectRoot.render(h(RouterProvider, { router: redirectRouter }));
    await sleep(0);
  });

  console.log('\n== Data redirect ==');
  console.log(`当前路径: ${redirectRouter.state.location.pathname}`);
  console.log(`页面内容: ${document.getElementById('login')?.textContent ?? '(none)'}`);
  await act(async () => redirectRoot.unmount());
}

main();
