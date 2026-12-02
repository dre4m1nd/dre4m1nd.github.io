// 稳态：按令牌桶额定速率 1000/s 恒定施压，看延迟是否正常
import http from 'k6/http';
import { check } from 'k6';

const BASE = __ENV.BASE || 'http://127.0.0.1:8099';

export const options = {
  scenarios: {
    steady: {
      executor: 'constant-arrival-rate',
      rate: 1000, timeUnit: '1s',
      duration: '15s',
      preAllocatedVUs: 200, maxVUs: 1000,
      exec: 'seckill',
    },
  },
};

export function setup() { http.post(`${BASE}/reset?stock=1000000`); }

export function seckill() {
  const uid = `u-${__VU}-${__ITER}`;
  const r = http.post(`${BASE}/seckill?uid=${uid}`);
  check(r, { 'status 是预期的': (x) => [200, 429, 410, 403].includes(x.status) });
}

export function teardown() {
  const r = http.get(`${BASE}/stats`);
  console.log('服务端统计: ' + r.body);
}
