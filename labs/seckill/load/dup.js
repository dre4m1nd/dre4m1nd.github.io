// 真实场景：有限用户池反复刷（连点、脚本），验证限购 + 防超卖同时成立
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const BASE = __ENV.BASE || 'http://127.0.0.1:8099';
const RATE = Number(__ENV.RATE || 1000);
const STOCK = Number(__ENV.STOCK || 100);
const USERS = Number(__ENV.USERS || 200);   // 用户池大小

const okCount = new Counter('bought_ok');
const overLimit = new Counter('overlimit_403');
const limited = new Counter('limited_429');
const soldOut = new Counter('soldout_410');

export const options = {
  scenarios: {
    s: {
      executor: 'constant-arrival-rate',
      rate: RATE, timeUnit: '1s',
      duration: '3s',
      preAllocatedVUs: 500, maxVUs: 3000,
      exec: 'seckill',
    },
  },
};

export function setup() { http.post(`${BASE}/reset?stock=${STOCK}`); }

export function seckill() {
  // 关键：uid 从固定池里取，大量重复
  const uid = `user-${Math.floor(Math.random() * USERS)}`;
  const r = http.post(`${BASE}/seckill?uid=${uid}`);
  if (r.status === 200) okCount.add(1);
  else if (r.status === 403) overLimit.add(1);
  else if (r.status === 429) limited.add(1);
  else if (r.status === 410) soldOut.add(1);
  check(r, { 'status 是预期的': (x) => [200, 403, 429, 410].includes(x.status) });
}

export function teardown() {
  console.log('服务端统计: ' + http.get(`${BASE}/stats`).body);
}
