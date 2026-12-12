// React 19 + Vue 3.5 + jsdom: 组件封装、props、slots/emits 对照
// 运行：node props-compare.js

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
global.SVGElement = dom.window.SVGElement;
global.Element = dom.window.Element;
global.Node = dom.window.Node;
global.Text = dom.window.Text;
global.Comment = dom.window.Comment;
global.DocumentFragment = dom.window.DocumentFragment;
global.IS_REACT_ACT_ENVIRONMENT = true;

const React = require('react');
const { createRoot } = require('react-dom/client');
const { act } = React;
const { jsx } = require('react/jsx-runtime');
const h = React.createElement;

const Vue = require('vue');
const { createApp, defineComponent, h: vh, ref, nextTick } = Vue;

function container(id) {
  const el = document.createElement('div');
  el.id = id;
  document.body.appendChild(el);
  return el;
}

async function reactRender(root, element) {
  await act(async () => {
    root.render(element);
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

// 1. 默认值：ES 默认参数只对 undefined 生效
function Greeting({ name = 'World' }) {
  return h('span', null, String(name));
}

// React 19 已移除函数组件的 defaultProps
function Legacy({ name }) {
  return h('span', null, String(name));
}
Legacy.defaultProps = { name: 'LegacyDefault' };

// props 是否被冻结？函数组件内部能不能改？
function ReadOnlyProps(props) {
  const frozen = Object.isFrozen(props);
  let mutation = 'allowed';
  try {
    props.name = 'changed-in-child';
  } catch (error) {
    mutation = error.constructor.name;
  }
  return h('span', null, `${frozen}|${mutation}|${props.name}`);
}

// 2. 受控 / 非受控
function Controlled({ value, onChange }) {
  return h('input', {
    id: 'controlled',
    value,
    onChange: event => onChange(event.target.value),
  });
}

function ControlledParent() {
  const [value, setValue] = React.useState('A');
  return h('div', null,
    h(Controlled, { value, onChange: setValue }),
    h('span', { id: 'controlled-state' }, value));
}

function Uncontrolled({ initial }) {
  return h('input', { id: 'uncontrolled', defaultValue: initial });
}

function UncontrolledParent() {
  const [initial, setInitial] = React.useState('A');
  return h('div', null,
    h(Uncontrolled, { initial }),
    h('span', { id: 'uncontrolled-prop' }, initial),
    h('button', {
      id: 'change-initial',
      onClick: () => setInitial('B'),
    }, 'change'));
}

// 3. React.memo：浅比较 props 的身份
let plainRenders = 0;
let memoRenders = 0;
let objectMemoRenders = 0;

function Plain({ label }) {
  plainRenders += 1;
  return h('span', null, label);
}

const Memo = React.memo(function Memo({ label }) {
  memoRenders += 1;
  return h('span', null, label);
});

const ObjectMemo = React.memo(function ObjectMemo({ config }) {
  objectMemoRenders += 1;
  return h('span', null, config.value);
});

function MemoParent() {
  const [n, setN] = React.useState(0);
  return h('div', null,
    h('button', { id: 'bump', onClick: () => setN(x => x + 1) }, `n=${n}`),
    h(Plain, { label: 'x' }),
    h(Memo, { label: 'x' }),
    h(ObjectMemo, { config: { value: 'x' } }));
}

// 4. children：默认插槽 + Children API + memo 身份
function SlotDemo({ header, footer, children }) {
  return h('section', null,
    header,
    h('span', { id: 'children-count' }, String(React.Children.count(children))),
    h('span', { id: 'children-array' }, String(React.Children.toArray(children).length)),
    h('div', { id: 'children-body' },
      React.Children.map(children, (child, index) =>
        h('span', { key: index }, child))),
    footer);
}

let onlyError = false;
try {
  React.Children.only([h('i'), h('i')]);
} catch {
  onlyError = true;
}

let wrapperRenders = 0;
const MemoWrapper = React.memo(function MemoWrapper({ children }) {
  wrapperRenders += 1;
  return h('div', { id: 'wrapper' }, children);
});

function ChildrenParent() {
  const [n, setN] = React.useState(0);
  return h('div', null,
    h('button', { id: 'bump-children', onClick: () => setN(x => x + 1) }, `n=${n}`),
    h(MemoWrapper, null, h('span', { id: 'child-content' }, 'child')));
}

async function main() {
  // ── React props 默认值与只读 ──
  const greetingRoot = createRoot(container('greeting'));
  await act(async () => {
    greetingRoot.render(h(React.Fragment, null,
      h('span', { id: 'g-undefined' }, h(Greeting)),
      h('span', { id: 'g-null' }, h(Greeting, { name: null })),
      h('span', { id: 'g-empty' }, h(Greeting, { name: '' }))));
  });
  console.log('== React props 默认值与只读 ==');
  console.log(`未传 name -> ${JSON.stringify(document.getElementById('g-undefined').textContent)}`);
  console.log(`name=null -> ${JSON.stringify(document.getElementById('g-null').textContent)}`);
  console.log(`name="" -> ${JSON.stringify(document.getElementById('g-empty').textContent)}`);

  const legacyRoot = createRoot(container('legacy'));
  const warnings = [];
  const originalError = console.error;
  console.error = (...args) => warnings.push(args.map(String).join(' '));
  await act(async () => {
    // 用 JSX runtime 渲染，模拟真实 JSX 编译结果
    legacyRoot.render(jsx(Legacy, {}));
  });
  console.error = originalError;
  console.log(`函数组件 defaultProps（JSX） -> ${JSON.stringify(document.getElementById('legacy').textContent)}`);
  console.log(`defaultProps 警告: ${warnings.length > 0}`);

  const readOnlyRoot = createRoot(container('readonly'));
  await act(async () => {
    readOnlyRoot.render(h(ReadOnlyProps, { name: 'Ada' }));
  });
  console.log(`props 冻结/改写结果 -> ${document.getElementById('readonly').textContent}`);
  await act(async () => {
    greetingRoot.unmount();
    legacyRoot.unmount();
    readOnlyRoot.unmount();
  });

  // ── 受控 / 非受控 ──
  const controlledRoot = createRoot(container('controlled-root'));
  await reactRender(controlledRoot, h(ControlledParent));
  await act(async () => {
    setInput(document.getElementById('controlled'), 'B');
  });
  console.log('\n== 受控 vs 非受控 ==');
  console.log(`controlled input=${document.getElementById('controlled').value}, state=${document.getElementById('controlled-state').textContent}`);

  const uncontrolledRoot = createRoot(container('uncontrolled-root'));
  await reactRender(uncontrolledRoot, h(UncontrolledParent));
  const uncontrolledInput = document.getElementById('uncontrolled');
  const valueBefore = uncontrolledInput.value;
  await act(async () => {
    document.getElementById('change-initial').dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }));
  });
  console.log(`uncontrolled input(改 prop 前)=${valueBefore}, input(改 prop 后)=${uncontrolledInput.value}, prop=${document.getElementById('uncontrolled-prop').textContent}`);
  await act(async () => {
    controlledRoot.unmount();
    uncontrolledRoot.unmount();
  });

  // ── React.memo ──
  const memoRoot = createRoot(container('memo-root'));
  await reactRender(memoRoot, h(MemoParent));
  await act(async () => {
    document.getElementById('bump').dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }));
  });
  console.log('\n== React.memo 与 props 身份 ==');
  console.log(`plain 渲染次数: ${plainRenders}`);
  console.log(`memo 渲染次数: ${memoRenders}`);
  console.log(`memo + 内联对象 props 渲染次数: ${objectMemoRenders}`);
  await act(async () => memoRoot.unmount());

  // ── children：默认插槽、Children API、memo 身份 ──
  const slotsRoot = createRoot(container('slots-root'));
  await reactRender(slotsRoot, h(SlotDemo, {
    header: h('h3', { id: 'slot-header' }, 'Header'),
    footer: h('footer', { id: 'slot-footer' }, 'Footer'),
  }, h('span', { id: 'slot-a' }, 'A'), h('span', { id: 'slot-b' }, 'B'), 'text'));

  console.log('\n== children 与 Children API ==');
  console.log(`children count: ${document.getElementById('children-count').textContent}`);
  console.log(`toArray length: ${document.getElementById('children-array').textContent}`);
  console.log(`具名 header/footer: ${document.getElementById('slot-header').textContent}/${document.getElementById('slot-footer').textContent}`);
  console.log(`Children.only(两个元素) 抛错: ${onlyError}`);

  const childrenRoot = createRoot(container('children-root'));
  await reactRender(childrenRoot, h(ChildrenParent));
  await act(async () => {
    document.getElementById('bump-children').dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }));
  });
  console.log(`memo wrapper 带 children 的渲染次数: ${wrapperRenders}`);
  await act(async () => {
    slotsRoot.unmount();
    childrenRoot.unmount();
  });

  // ── Vue 3：defaults / slots / emits / attrs / v-model ──
  const VueModal = defineComponent({
    props: {
      title: { type: String, required: true },
      open: { type: Boolean, default: true },
      size: { type: String, default: 'md' },
    },
    emits: ['close'],
    setup(props, { slots, emit }) {
      return () => props.open
        ? vh('div', { class: ['modal', `modal--${props.size}`] }, [
          vh('h2', null, props.title),
          slots.default?.(),
          vh('footer', null, slots.footer?.()),
          vh('button', {
            id: 'vue-close',
            onClick: () => emit('close'),
          }, 'close'),
        ])
        : null;
    },
  });

  let vueClosed = 0;
  const VueParent = defineComponent({
    setup() {
      return () => vh(VueModal, {
        title: 'Hello',
        class: 'from-parent',
        onClose: () => { vueClosed += 1; },
      }, {
        default: () => vh('p', { id: 'vue-body' }, 'body'),
        footer: () => vh('span', { id: 'vue-footer' }, 'footer'),
      });
    },
  });

  const vueHost = container('vue-host');
  const vueApp = createApp(VueParent);
  vueApp.mount(vueHost);
  await nextTick();

  const vueRoot = vueHost.querySelector('.modal');
  console.log('\n== Vue 3 props / slots / emits / attrs ==');
  console.log(`默认 size class: ${vueRoot.className}`);
  console.log(`默认插槽: ${document.getElementById('vue-body').textContent}`);
  console.log(`具名插槽: ${document.getElementById('vue-footer').textContent}`);

  document.getElementById('vue-close').dispatchEvent(
    new dom.window.MouseEvent('click', { bubbles: true }));
  await nextTick();
  console.log(`emit close 次数: ${vueClosed}`);
  vueApp.unmount();

  // ── Vue 的 v-model 合同：modelValue + update:modelValue ──
  const VueModelInput = defineComponent({
    props: { modelValue: { type: String, default: '' } },
    emits: ['update:modelValue'],
    setup(props, { emit }) {
      return () => vh('input', {
        id: 'vue-model',
        value: props.modelValue,
        onInput: event => emit('update:modelValue', event.target.value),
      });
    },
  });

  const VueModelParent = defineComponent({
    setup() {
      const value = ref('A');
      return () => vh('div', null,
        vh(VueModelInput, {
          modelValue: value.value,
          'onUpdate:modelValue': next => { value.value = next; },
        }),
        vh('span', { id: 'vue-model-state' }, value.value));
    },
  });

  const vueModelHost = container('vue-model-host');
  const vueModelApp = createApp(VueModelParent);
  vueModelApp.mount(vueModelHost);
  await nextTick();
  setInput(document.getElementById('vue-model'), 'B');
  await nextTick();
  console.log(`v-model 合同: input=${document.getElementById('vue-model').value}, state=${document.getElementById('vue-model-state').textContent}`);
  vueModelApp.unmount();
}

main();
