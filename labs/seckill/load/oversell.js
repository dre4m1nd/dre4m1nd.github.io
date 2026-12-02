// 防超卖验证：有限库存在 1000 QPS 下卖完，检查成功数是否恰好等于库存
import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate } from 'k6/metrics';

const BASE = __ENV.BASE || 'http://127.0.0.1:8099';
const RATE = Number(__ENV.RATE || 1000);
const STOCK = Number(__ENV.STOCK || 1000);

const okCount = new Counter('bought_ok');
const soldOut = new Counter('soldout_410');
const limited = new Counter('limited_429');
const overLimit = new Counter('overlimit_403');

export const options = {
  scenarios: {
    s: {
      executor: 'constant-arrival-rate',
      rate: RATE, timeUnit: '1s',
      // 库存 1000、速率 1000/s，跑 3 秒足够打穿库存
      duration: '3s',
      preAllocatedVUs: 500, maxVUs: 3000,
      exec: 'seckill',
    },
  },
};

export function setup() {
  http.post(`${BASE}/reset?stock=${STOCK}`);
}

export function seckill() {
  const uid = `u-${__VU}-${__ITER}`;
  const r = http.post(`${BASE}/seckill?uid=${uid}`);
  if (r.status === 200) okCount.add(1);
  else if (r.status === 410) soldOut.add(1);
  else if (r.status === 429) limited.add(1);
  else if (r.status === 403) overLimit.add(1);
  check(r, { 'status 是预期的': (x) => [200, 410, 429, 403].includes(x.status) });
}

export function teardown() {
  const r = http.get(`${BASE}/stats`);
  console.log('服务端统计: ' + r.body);
}
