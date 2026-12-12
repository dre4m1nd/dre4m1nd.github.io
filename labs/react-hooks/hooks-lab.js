// React 19 + jsdom: 常用 Hook 与自定义 Hook 的行为实验
// 运行：node hooks-lab.js

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});

global.window = dom.window;
global.document = dom.window.document;
global.navigator = dom.window.navigator;
global.HTMLElement = dom.window.HTMLElement;
global.HTMLInputElement = dom.window.HTMLInputElement;
global.IS_REACT_ACT_ENVIRONMENT = true;

const React = require('react');
const { createRoot } = require('react-dom/client');
const {
  act, useCallback, useContext, useEffect, useId, useLayoutEffect,
  useMemo, useReducer, useRef, useState, createContext,
} = React;
const h = React.createElement;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function container(id) {
  const el = document.createElement('div');
  el.id = id;
  document.body.appendChild(el);
  return el;
}

async function render(root, element) {
  await act(async () => {
    root.render(element);
  });
}

async function click(id) {
  await act(async () => {
    document.getElementById(id).dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }));
  });
}

function setInput(el, value) {
  const setter = Object.getOwnPropertyDescriptor(
    dom.window.HTMLInputElement.prototype,
    'value',
  ).set;
  setter.call(el, value);
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
}

async function main() {
  // ── 1. effect 顺序与清理 ──
  const effectLog = [];

  function Child({ id }) {
    useEffect(() => {
      effectLog.push(`child${id}:mount`);
      return () => effectLog.push(`child${id}:cleanup`);
    }, []);
    return h('i', null, id);
  }

  function EffectParent() {
    useEffect(() => {
      effectLog.push('parent:mount');
      return () => effectLog.push('parent:cleanup');
    }, []);
    return h(React.Fragment, null,
      h(Child, { id: 1 }),
      h(Child, { id: 2 }));
  }

  const effectRoot = createRoot(container('effect-root'));
  await render(effectRoot, h(EffectParent));
  console.log('== effect 顺序与清理 ==');
  console.log(`mount: ${effectLog.join(' -> ')}`);
  effectLog.length = 0;
  await act(async () => effectRoot.unmount());
  console.log(`unmount: ${effectLog.join(' -> ')}`);

  // ── 2. 依赖数组：对象每次渲染都是新引用 ──
  let objectRuns = 0;
  let stableRuns = 0;

  function ObjectDeps() {
    const [n, setN] = useState(0);
    const options = { page: 1 };
    useEffect(() => {
      objectRuns += 1;
    }, [options]);
    return h('button', { id: 'object-bump', onClick: () => setN(v => v + 1) }, `n=${n}`);
  }

  function StableDeps() {
    const [n, setN] = useState(0);
    const options = useMemo(() => ({ page: 1 }), []);
    useEffect(() => {
      stableRuns += 1;
    }, [options]);
    return h('button', { id: 'stable-bump', onClick: () => setN(v => v + 1) }, `n=${n}`);
  }

  const objectRoot = createRoot(container('object-root'));
  await render(objectRoot, h(React.Fragment, null,
    h(ObjectDeps), h(StableDeps)));
  await click('object-bump');
  await click('object-bump');
  await click('stable-bump');
  await click('stable-bump');
  console.log('\n== 依赖数组 ==');
  console.log(`内联对象 options 的 effect 次数: ${objectRuns}`);
  console.log(`useMemo 稳定 options 的 effect 次数: ${stableRuns}`);
  await act(async () => objectRoot.unmount());

  // ── 3. 闭包：effect 捕获的是那次渲染的值 ──
  let staleTick;
  let functionalTick;

  function StaleClosure() {
    const [count, setCount] = useState(0);
    useEffect(() => {
      staleTick = () => setCount(count + 1);
    }, []);
    useEffect(() => {
      functionalTick = () => setCount(c => c + 1);
    }, []);
    return h('span', { id: 'stale-count' }, String(count));
  }

  const staleRoot = createRoot(container('stale-root'));
  await render(staleRoot, h(StaleClosure));
  await act(async () => { staleTick(); staleTick(); });
  console.log('\n== 闭包 ==');
  console.log(`staleTick × 2 -> ${document.getElementById('stale-count').textContent}`);
  await act(async () => { functionalTick(); functionalTick(); });
  console.log(`再 functionalTick × 2 -> ${document.getElementById('stale-count').textContent}`);
  await act(async () => staleRoot.unmount());

  // ── 4. useRef：改值不触发渲染 ──
  let refValue = 0;

  function RefDemo() {
    const [state, setState] = useState(0);
    const ref = useRef(0);
    const renders = useRef(0);
    renders.current += 1;

    return h('div', null,
      h('span', { id: 'ref-renders' }, String(renders.current)),
      h('span', { id: 'ref-state' }, String(state)),
      h('span', { id: 'ref-value' }, String(ref.current)),
      h('button', { id: 'ref-bump', onClick: () => { ref.current += 1; refValue = ref.current; } }, 'ref++'),
      h('button', { id: 'ref-state-bump', onClick: () => setState(v => v + 1) }, 'state++'));
  }

  const refRoot = createRoot(container('ref-root'));
  await render(refRoot, h(RefDemo));
  await click('ref-bump');
  await click('ref-bump');
  console.log('\n== useRef ==');
  console.log(`ref 改两次后: renders=${document.getElementById('ref-renders').textContent}, 显示值=${document.getElementById('ref-value').textContent}, ref.current=${refValue}`);
  await click('ref-state-bump');
  console.log(`再改一次 state: renders=${document.getElementById('ref-renders').textContent}, 显示值=${document.getElementById('ref-value').textContent}`);
  await act(async () => refRoot.unmount());

  // ── 5. useContext：value 对象身份导致消费者重渲染 ──
  const ThemeContext = createContext({ n: 0 });
  let plainCtxRenders = 0;
  let memoCtxRenders = 0;

  function PlainConsumer() {
    plainCtxRenders += 1;
    const value = useContext(ThemeContext);
    return h('span', null, value.n);
  }

  const MemoConsumer = React.memo(function MemoConsumer() {
    memoCtxRenders += 1;
    const value = useContext(ThemeContext);
    return h('span', null, value.n);
  });

  function PlainProvider() {
    const [n] = useState(0);
    const [other, setOther] = useState(0);
    return h(ThemeContext.Provider, { value: { n } },
      h('button', { id: 'ctx-plain-bump', onClick: () => setOther(v => v + 1) }, `other=${other}`),
      h(PlainConsumer));
  }

  function MemoProvider() {
    const [n] = useState(0);
    const [other, setOther] = useState(0);
    const value = useMemo(() => ({ n }), [n]);
    return h(ThemeContext.Provider, { value },
      h('button', { id: 'ctx-memo-bump', onClick: () => setOther(v => v + 1) }, `other=${other}`),
      h(MemoConsumer));
  }

  const ctxPlainRoot = createRoot(container('ctx-plain-root'));
  const ctxMemoRoot = createRoot(container('ctx-memo-root'));
  await render(ctxPlainRoot, h(PlainProvider));
  await render(ctxMemoRoot, h(MemoProvider));
  await click('ctx-plain-bump');
  await click('ctx-memo-bump');
  console.log('\n== useContext ==');
  console.log(`内联 value: consumer 渲染 ${plainCtxRenders} 次`);
  console.log(`useMemo value: consumer 渲染 ${memoCtxRenders} 次`);
  await act(async () => {
    ctxPlainRoot.unmount();
    ctxMemoRoot.unmount();
  });

  // ── 6. useLayoutEffect vs useEffect 顺序 ──
  const layoutOrder = [];
  function LayoutDemo() {
    useLayoutEffect(() => {
      layoutOrder.push('useLayoutEffect');
    }, []);
    useEffect(() => {
      layoutOrder.push('useEffect');
    }, []);
    return h('span', null, 'layout');
  }

  const layoutRoot = createRoot(container('layout-root'));
  await render(layoutRoot, h(LayoutDemo));
  console.log('\n== layout vs passive ==');
  console.log(`执行顺序: ${layoutOrder.join(' -> ')}`);
  await act(async () => layoutRoot.unmount());

  // ── 7. useId：唯一且跨渲染稳定 ──
  function IdDemo() {
    const id = useId();
    const [n, setN] = useState(0);
    return h('div', null,
      h('input', { id, readOnly: true }),
      h('button', { id: 'id-bump', onClick: () => setN(v => v + 1) }, `n=${n}`));
  }

  const idRoot = createRoot(container('id-root'));
  await render(idRoot, h(React.Fragment, null,
    h(IdDemo), h(IdDemo)));
  const idsBefore = [...document.querySelectorAll('#id-root input')].map(el => el.id);
  await click('id-bump');
  const idsAfter = [...document.querySelectorAll('#id-root input')].map(el => el.id);
  console.log('\n== useId ==');
  console.log(`两个 id: ${idsBefore.join(' / ')}`);
  console.log(`唯一: ${new Set(idsBefore).size === idsBefore.length}, 重渲染后稳定: ${idsBefore.join() === idsAfter.join()}`);
  await act(async () => idRoot.unmount());

  // ── 8. 自定义 Hook：useToggle / useDebounce / useLocalStorage ──
  function useToggle(initial = false) {
    const [on, setOn] = useState(initial);
    const toggle = useCallback(() => setOn(v => !v), []);
    return [on, toggle];
  }

  function useDebounce(value, delay) {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
      const id = setTimeout(() => setDebounced(value), delay);
      return () => clearTimeout(id);
    }, [value, delay]);
    return debounced;
  }

  function useLocalStorage(key, initial) {
    const [value, setValue] = useState(() => {
      const raw = window.localStorage.getItem(key);
      return raw === null ? initial : JSON.parse(raw);
    });
    useEffect(() => {
      window.localStorage.setItem(key, JSON.stringify(value));
    }, [key, value]);
    return [value, setValue];
  }

  function CustomDemo() {
    const [on, toggle] = useToggle(false);
    const [text, setText] = useState('A');
    const debounced = useDebounce(text, 40);
    const [stored, setStored] = useLocalStorage('hooks-lab-key', 'A');

    return h('div', null,
      h('button', { id: 'toggle', onClick: toggle }, String(on)),
      h('input', {
        id: 'debounce-input',
        value: text,
        onChange: e => setText(e.target.value),
      }),
      h('span', { id: 'debounce-value' }, debounced),
      h('button', { id: 'storage-set', onClick: () => setStored('B') }, 'store B'),
      h('span', { id: 'storage-value' }, stored),
      h('span', { id: 'storage-raw' }, window.localStorage.getItem('hooks-lab-key') || ''));
  }

  window.localStorage.removeItem('hooks-lab-key');
  const customRoot = createRoot(container('custom-root'));
  await render(customRoot, h(CustomDemo));
  await click('toggle');
  const toggleText = document.getElementById('toggle').textContent;

  await act(async () => {
    setInput(document.getElementById('debounce-input'), 'B');
  });
  const debounceImmediate = document.getElementById('debounce-value').textContent;
  await act(async () => {
    await sleep(70);
  });
  const debounceLater = document.getElementById('debounce-value').textContent;

  await click('storage-set');
  const stored = document.getElementById('storage-value').textContent;
  const storedRaw = window.localStorage.getItem('hooks-lab-key');

  console.log('\n== 自定义 Hook ==');
  console.log(`useToggle: ${toggleText}`);
  console.log(`useDebounce: 输入 B 后立即=${debounceImmediate}, 70ms 后=${debounceLater}`);
  console.log(`useLocalStorage: state=${stored}, localStorage=${storedRaw}`);
  await act(async () => customRoot.unmount());
}

main();
