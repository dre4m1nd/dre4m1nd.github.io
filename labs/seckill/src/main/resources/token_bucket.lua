-- 令牌桶：原子取令牌
--
-- KEYS[1] = 桶的 key
-- ARGV[1] = 容量 capacity（突发上限）
-- ARGV[2] = 每秒补充速率 rate
-- ARGV[3] = 本次请求的令牌数 want
-- ARGV[4] = 当前时间（秒，浮点；由客户端传入，保证多实例用同一个时钟）
--
-- 返回 1 = 放行，0 = 拒绝
--
-- 关键点：读、补充、判断、扣减、写回全部在一个脚本里。
-- 拆成 Java 侧的 GET + SET 两次往返就会超额放行（实测 200 并发全部放行）。

local key      = KEYS[1]
local capacity = tonumber(ARGV[1])
local rate     = tonumber(ARGV[2])
local want     = tonumber(ARGV[3])
local now      = tonumber(ARGV[4])

-- 桶里存两个字段：tokens（剩余令牌）、ts（上次补充时间）
local data   = redis.call('HMGET', key, 'tokens', 'ts')
local tokens = tonumber(data[1])
local ts     = tonumber(data[2])

if tokens == nil then
  tokens = capacity          -- 新桶：满的
  ts = now
end

-- 按经过时间补充；max(0, ...) 钳住时钟回拨
local delta = math.max(0, now - ts)
tokens = math.min(capacity, tokens + delta * rate)

if tokens >= want then
  tokens = tokens - want
  redis.call('HMSET', key, 'tokens', tokens, 'ts', now)
  -- 桶空后 capacity/rate 秒内会重新装满，TTL 设长一点避免频繁重建
  redis.call('EXPIRE', key, math.ceil(capacity / rate) + 1)
  return 1
else
  redis.call('HMSET', key, 'tokens', tokens, 'ts', now)
  return 0
end
