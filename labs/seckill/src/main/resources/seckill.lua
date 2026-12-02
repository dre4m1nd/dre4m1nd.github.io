-- 秒杀扣减：库存判断 + 用户累计限购 + 扣减，三件事必须在同一个脚本里
--
-- KEYS[1] = 库存 key（string，值为剩余数量）
-- KEYS[2] = 用户已购 hash（field = uid，value = 该用户已买数量）
-- ARGV[1] = 用户 id
-- ARGV[2] = 本次想买的数量 want
-- ARGV[3] = 每个用户的累计限购上限 limit
--
-- 返回 { code, 剩余库存, 该用户已买数量 }
--   code =  1 扣减成功
--   code =  0 库存不足
--   code = -1 超过用户限购
--   code = -2 库存 key 不存在（没预热，或活动未开始）
--
-- 为什么必须是一个脚本：
--   限购判断读的是「该用户已买多少」，扣减写的是「库存」和「已买」。
--   拆成多条命令，两步之间别的请求可以插进来，用户就能超买、库存也能超卖。

local stockKey  = KEYS[1]
local boughtKey = KEYS[2]
local uid       = ARGV[1]
local want      = tonumber(ARGV[2])
local limit     = tonumber(ARGV[3])

-- 没预热就别扣，避免把不存在的 key 当成 0 库存静默失败
local stockRaw = redis.call('GET', stockKey)
if not stockRaw then
  return { -2, -1, 0 }
end
local stock = tonumber(stockRaw)

-- 该用户已经买了多少（累计，不是只看有没有买过）
local bought = tonumber(redis.call('HGET', boughtKey, uid) or '0')

-- 限购：累计已买 + 本次想买 不能超过上限
if bought + want > limit then
  return { -1, stock, bought }
end

-- 库存：不够就拒，不扣
if stock < want then
  return { 0, stock, bought }
end

-- 到这里两个条件都满足，一起扣
redis.call('DECRBY', stockKey, want)
redis.call('HINCRBY', boughtKey, uid, want)

return { 1, stock - want, bought + want }
