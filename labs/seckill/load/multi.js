// 稳态多档位压测：每档恒定 RPS 跑 10 秒，看延迟和放行率
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const BASE = __ENV.BASE || 'http://127.0.0.1:8099';
const RATE = Number(__ENV.RATE || 1000);

const limited = new Counter('limited_429');

export const options = {
  scenarios: {
    s: {
      executor: 'constant-arrival-rate',
      rate: RATE, timeUnit: '1s',
      duration: '10s',
      preAllocatedVUs: 500, maxVUs: 5000,
      exec: 'seckill',
    },
  },
};

export function setup() { http.post(`${BASE}/reset?stock=1000000`); }

export function seckill() {
  const uid = `u-${__VU}-${__ITER}`;
  const r = http.post(`${BASE}/seckill?uid=${uid}`);
  if (r.status === 429) limited.add(1);
  check(r, { 'status 是预期的': (x) => [200, 429, 410, 403].includes(x.status) });
}

export function teardown() {
  const r = http.get(`${BASE}/stats`);
  console.log(`RATE=${RATE} 服务端统计: ` + r.body);
}
