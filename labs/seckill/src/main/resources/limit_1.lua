-- 每人限购 1 张
--
-- KEYS[1] = 库存 key（string，剩余张数）
-- KEYS[2] = 已购集合（set，成员是 uid）
-- ARGV[1] = uid
-- ARGV[2] = 本次想买几张 want
--
-- 返回 { code, 剩余库存 }
--   code =  1 成功
--   code =  0 库存不足
--   code = -1 已买过（限购）
--   code = -2 库存 key 不存在（没预热）
--   code = -3 want 非法（限购 1 张时只能买 1 张）
--
-- 为什么必须有 -3：
--   限购 1 张时，如果允许 want=5，用户第一次就能一次买走 5 张 ——
--   SISMEMBER 只回答「买过没有」，不回答「买了几张」。
--   所以这一版必须把 want 钉死在 1，否则限购形同虚设。

local stockKey  = KEYS[1]
local boughtKey = KEYS[2]
local uid       = ARGV[1]
local want      = tonumber(ARGV[2])

-- 限购 1 张，只接受买 1 张
if want ~= 1 then
  return { -3, tonumber(redis.call('GET', stockKey) or '-1') }
end

local stockRaw = redis.call('GET', stockKey)
if not stockRaw then
  return { -2, -1 }
end
local stock = tonumber(stockRaw)

-- 买过就直接拒
if redis.call('SISMEMBER', boughtKey, uid) == 1 then
  return { -1, stock }
end

-- 库存不够就拒，不扣
if stock < 1 then
  return { 0, stock }
end

-- 判断全过，一起扣
redis.call('DECRBY', stockKey, 1)
redis.call('SADD', boughtKey, uid)

return { 1, stock - 1 }
