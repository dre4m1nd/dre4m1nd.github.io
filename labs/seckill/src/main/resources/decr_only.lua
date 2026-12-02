-- 对照用：错误写法 —— 先读库存再扣，中间有窗口
--
-- 这个脚本本身是原子的（Lua 整体执行），所以它能「恰好卖完」。
-- 把它放在这里是为了说明：原子性来自「一个脚本 = 一条命令」，
-- 而不是来自「用了 Lua」这个形式。真正的错误写法在 Java 侧（见 Bench.java 的 naiveMode）。

local stockKey = KEYS[1]
local want     = tonumber(ARGV[1])

local stock = tonumber(redis.call('GET', stockKey) or '0')
if stock < want then
  return 0
end
redis.call('DECRBY', stockKey, want)
return 1
