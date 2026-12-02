// k6 压测脚本：秒杀接口，开环按到达率施压
//
// 跑法（先启动 SeckillServer）：
//   k6 run -e BASE=http://127.0.0.1:8099 -e SCENE=ping stress.js     # 框架上限
//   k6 run -e BASE=http://127.0.0.1:8099 -e SCENE=seckill stress.js # 业务上限
//
// 为什么用 arrival-rate（开环）而不是固定 VU（闭环）：
//   闭环是「N 个虚拟用户不停发，发完等响应」，测出来的是「这 N 个用户能产生多少压力」，
//   不是服务端能扛多少。开环按「每秒多少个请求」施压，测的才是吞吐上限。

import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate } from 'k6/metrics';

const BASE = __ENV.BASE || 'http://127.0.0.1:8099';
const SCENE = __ENV.SCENE || 'seckill';
const STOCK = Number(__ENV.STOCK || 1000000);

const limited = new Counter('limited_429');      // 令牌桶拒绝
const soldOut = new Counter('soldout_410');
const overLimit = new Counter('overlimit_403');
const okRate = new Rate('ok_rate');

// 阶梯：每档跑 12 秒，看延迟怎么随 RPS 涨
const stages = [
  { rps: 500,    secs: 12 },
  { rps: 2000,   secs: 12 },
  { rps: 5000,   secs: 12 },
  { rps: 10000,  secs: 12 },
  { rps: 15000,  secs: 12 },
];

export const options = {
  scenarios: {
    main: {
      executor: 'ramping-arrival-rate',
      startRate: 500, timeUnit: '1s',
      stages: stages.map(s => ({ target: s.rps, duration: s.secs + 's' })),
      // VU 给足，避免「VU 不够导致丢迭代」这种工具侧瓶颈掩盖服务端瓶颈
      preAllocatedVUs: 2000, maxVUs: 8000,
      exec: 'run',
    },
  },
  thresholds: {
    // 只记录，不硬卡，跑完看数字
    'http_req_duration': ['p(95)<5000'],
  },
};

export function setup() {
  http.post(`${BASE}/reset?stock=${STOCK}`);
}

function seckill() {
  // 每个请求一个不同 uid，避免限购提前挡掉，才能压到扣减层
  const uid = `u-${__VU}-${__ITER}`;
  const r = http.post(`${BASE}/seckill?uid=${uid}`);
  if (r.status === 200) okRate.add(1); else okRate.add(0);
  if (r.status === 429) limited.add(1);
  else if (r.status === 410) soldOut.add(1);
  else if (r.status === 403) overLimit.add(1);
  check(r, { 'status 是预期的': (x) => [200, 429, 410, 403].includes(x.status) });
}

function ping() {
  const r = http.get(`${BASE}/ping`);
  check(r, { 'ping 200': (x) => x.status === 200 });
}

export function run() {
  if (SCENE === 'ping') ping();
  else seckill();
}

export function teardown() {
  const r = http.get(`${BASE}/stats`);
  console.log('服务端统计: ' + r.body);
}
