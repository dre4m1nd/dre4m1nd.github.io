// React 19 + jsdom: key 的身份匹配、短路条件渲染的数字陷阱
// 运行：node lists-conditions.js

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
const { createRoot } = require('react-dom/client');
const { act } = React;
const h = React.createElement;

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

async function click(element) {
  await act(async () => {
    element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  });
}

async function captureWarnings(renderFn) {
  const original = console.error;
  const messages = [];
  console.error = (...args) => {
    messages.push(args.map(String).join(' '));
  };
  try {
    await renderFn();
  } finally {
    console.error = original;
  }
  return messages;
}

// 1. 短路：左边是数字时，0 会被渲染出来
function ShortCircuit({ count, items }) {
  return h('div', null,
    h('span', { id: 'and' }, count && h('b', null, 'shown')),
    h('span', { id: 'gt' }, count > 0 && h('b', null, 'shown')),
    h('span', { id: 'len' }, items.length && h('b', null, 'items')),
    h('span', { id: 'len-gt' }, items.length > 0 && h('b', null, 'items')));
}

// 2. 每行有自己的 state，用来观察 key 变化时 state 跟着谁
function Row({ label }) {
  const [count, setCount] = React.useState(0);
  return h('li', null,
    h('span', { className: 'label' }, label),
    h('button', { onClick: () => setCount(c => c + 1) }, `+${count}`));
}

function List({ items, idKey }) {
  return h('ul', null, items.map((item, index) =>
    h(Row, {
      key: idKey ? item.id : index,
      label: item.label,
    })));
}

async function main() {
  // ── 短路条件渲染 ──
  const shortRoot = createRoot(container('short'));
  await render(shortRoot, h(ShortCircuit, { count: 0, items: [] }));

  console.log('== 短路：0 和 0 长度会被渲染出来 ==');
  for (const [label, id] of [
    ['count && ...        ', 'and'],
    ['count > 0 && ...    ', 'gt'],
    ['items.length && ... ', 'len'],
    ['items.length > 0 && ', 'len-gt'],
  ]) {
    const text = document.getElementById(id).textContent;
    console.log(`${label} -> text=${JSON.stringify(text)}`);
  }
  await act(async () => shortRoot.unmount());

  // ── key 警告 ──
  const warnRoot = createRoot(container('warn'));

  const missing = await captureWarnings(async () => {
    await render(warnRoot, h('ul', null,
      ['A', 'B'].map(label => h('li', null, label))));
  });

  const duplicate = await captureWarnings(async () => {
    await render(warnRoot, h('ul', null,
      ['A', 'B'].map(label => h('li', { key: 1 }, label))));
  });

  const unique = await captureWarnings(async () => {
    await render(warnRoot, h('ul', null,
      ['A', 'B'].map((label, index) => h('li', { key: index }, label))));
  });

  console.log('\n== key 警告 ==');
  console.log(`缺 key 警告: ${missing.some(m => m.includes('unique "key"'))}`);
  console.log(`重复 key 警告: ${duplicate.some(m => m.includes('same key'))}`);
  console.log(`唯一 key 警告: ${unique.length > 0}`);
  await act(async () => warnRoot.unmount());

  // ── 删除第一项后，行 state 跟着位置还是跟着数据 ──
  const items = [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'B' },
    { id: 'c', label: 'C' },
  ];

  async function stateAfterDelete(idKey) {
    const el = container(`list-${idKey ? 'id' : 'index'}`);
    const root = createRoot(el);
    await render(root, h(List, { items, idKey }));

    const firstButton = el.querySelectorAll('li button')[0];
    await click(firstButton);
    await click(firstButton);

    // 删掉 A，只留 B、C
    await render(root, h(List, { items: items.slice(1), idKey }));
    const rows = [...el.querySelectorAll('li')].map(li => li.textContent);
    await act(async () => root.unmount());
    return rows;
  }

  const indexRows = await stateAfterDelete(false);
  const idRows = await stateAfterDelete(true);

  console.log('\n== 删除第一项后，行 state 跟着谁 ==');
  console.log(`index key: ${indexRows.join(', ')}`);
  console.log(`id key:    ${idRows.join(', ')}`);
}

main();
