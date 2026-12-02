-- 每人限购 2 张
--
-- KEYS[1] = 库存 key（string，剩余张数）
-- KEYS[2] = 用户已购 hash（field = uid，value = 已买张数）
-- ARGV[1] = uid
-- ARGV[2] = 本次想买几张 want
-- ARGV[3] = 每人上限 limit（这一版固定传 2，留参数是为了复用到限购 N）
--
-- 返回 { code, 剩余库存, 该用户已买张数 }
--   code =  1 成功
--   code =  0 库存不足
--   code = -1 超过限购
--   code = -2 库存 key 不存在（没预热）
--
-- 为什么限购 2 张不能再用 set：
--   set 只能表达「有 / 没有」，表达不了「已经买了 1 张还是 2 张」。
--   用 hash 记数量，判断的是「已买 + 本次 > 上限」。
--
-- 两个必须整单通过的场景：
--   1. 一次买 2 张：库存必须有 2 张，否则整单拒（不能扣 1 张让用户以为买到了 2 张）
--   2. 分两次各买 1 张：第一次 bought=0->1，第二次 bought=1->2，第三次 2+1>2 被拒

local stockKey  = KEYS[1]
local boughtKey = KEYS[2]
local uid       = ARGV[1]
local want      = tonumber(ARGV[2])
local limit     = tonumber(ARGV[3])

local stockRaw = redis.call('GET', stockKey)
if not stockRaw then
  return { -2, -1, 0 }
end
local stock = tonumber(stockRaw)

-- 已经买了几张
local bought = tonumber(redis.call('HGET', boughtKey, uid) or '0')

-- 限购：累计已买 + 本次 不能超过上限
if bought + want > limit then
  return { -1, stock, bought }
end

-- 库存：不够就整单拒，不扣
if stock < want then
  return { 0, stock, bought }
end

redis.call('DECRBY', stockKey, want)
redis.call('HINCRBY', boughtKey, uid, want)

return { 1, stock - want, bought + want }
