import { build, createServer } from 'vite';
import { createServer as createHttpServer } from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();

async function listFiles(dir) {
  const out = [];
  for (const name of await readdir(dir, { recursive: true })) {
    const p = path.join(dir, name);
    const s = await stat(p);
    if (s.isFile()) out.push({ path: name, size: s.size });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

async function timedBuild(options) {
  const started = performance.now();
  const result = await build({
    logLevel: 'silent',
    ...options,
  });
  return { result, ms: Math.round(performance.now() - started) };
}

async function main() {
  const dev = await timedBuild({
    mode: 'development',
    build: { outDir: 'dist-dev' },
  });
  const prod = await timedBuild({
    mode: 'production',
    build: { outDir: 'dist-prod' },
  });
  const base = await timedBuild({
    mode: 'production',
    base: '/blog/',
    build: { outDir: 'dist-base' },
  });

  console.log('== 构建耗时（单次，含配置加载）==');
  console.log(`dev mode:  ${dev.ms}ms`);
  console.log(`prod mode: ${prod.ms}ms`);
  console.log(`base=/blog/: ${base.ms}ms`);

  console.log('\n== dist-prod 文件 ==');
  for (const f of await listFiles(path.join(root, 'dist-prod'))) {
    console.log(`${f.size.toString().padStart(6)}  ${f.path}`);
  }

  const prodJs = await readFile(
    path.join(root, 'dist-prod', (await listFiles(path.join(root, 'dist-prod')))
      .find(f => f.path.endsWith('.js') && f.path.includes('index')).path),
    'utf8',
  );
  const devJs = await readFile(
    path.join(root, 'dist-dev', (await listFiles(path.join(root, 'dist-dev')))
      .find(f => f.path.endsWith('.js') && f.path.includes('index')).path),
    'utf8',
  );

  console.log('\n== define / env =="');
  console.log(`prod bundle 含 VITE_APP_NAME: ${prodJs.includes('Vite Lab Prod')}`);
  const has = (code, value) => code.includes(`\`${value}\``) || code.includes(`"${value}"`) || code.includes(`'${value}'`);
  console.log(`prod bundle 含 __BUILD_CHANNEL__=prod: ${has(prodJs, 'prod')}`);
  console.log(`dev bundle 含 VITE_APP_NAME: ${devJs.includes('Vite Lab Dev')}`);
  console.log(`dev bundle 含 __BUILD_CHANNEL__=dev: ${has(devJs, 'dev')}`);
  console.log(`secret 出现在 bundle: ${prodJs.includes('top-secret') || devJs.includes('top-secret')}`);

  const aliasOk = prodJs.includes('alias-ok');
  console.log(`alias @/greet.js 构建成功: ${aliasOk}`);

  const baseHtml = await readFile(path.join(root, 'dist-base', 'index.html'), 'utf8');
  const urls = [...baseHtml.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]);
  console.log('\n== base=/blog/ 的 index.html 资源路径 ==');
  console.log(urls.filter(u => u.includes('assets')).join('\n'));

  const defaultHtml = await readFile(path.join(root, 'dist-prod', 'index.html'), 'utf8');
  const defaultUrls = [...defaultHtml.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]);
  console.log('\n== base=/ 的 index.html 资源路径 ==');
  console.log(defaultUrls.filter(u => u.includes('assets')).join('\n'));

  console.log('\n== 资源内联（assetsInlineLimit=1024）==');
  const prodFiles = await listFiles(path.join(root, 'dist-prod'));
  console.log(`small.svg 作为文件输出: ${prodFiles.some(f => f.path.includes('small'))}`);
  console.log(`big.svg 作为文件输出: ${prodFiles.some(f => f.path.includes('big'))}`);
  console.log('index JS 里 small.svg 是 data URI: ' + /data:image\/svg\+xml/.test(prodJs));

  console.log('\n== codeSplitting.groups ==');
  const chunks = (prod.result.output || []).filter(o => o.type === 'chunk');
  for (const c of chunks) console.log(`${c.fileName} (${c.code.length} B)`);

  // dev server + proxy
  const mock = createHttpServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ url: req.url, host: req.headers.host }));
  });
  await new Promise(resolve => mock.listen(8787, '127.0.0.1', resolve));

  const started = performance.now();
  const server = await createServer({
    configFile: path.resolve(root, 'vite.config.js'),
    logLevel: 'silent',
    server: { port: 5199, strictPort: true },
  });
  await server.listen();
  const startMs = Math.round(performance.now() - started);

  const res = await fetch('http://127.0.0.1:5199/api/hello?x=1');
  const body = await res.text();

  console.log('\n== dev server + proxy ==');
  console.log(`createServer + listen: ${startMs}ms`);
  console.log(`GET /api/hello?x=1 -> ${res.status} ${body}`);

  await server.close();
  await new Promise(resolve => mock.close(resolve));
}

main();
