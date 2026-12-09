---
title: Linux 和 macOS 为什么值得用 zsh：不是主题好看，是交互模型更完整
date: 2026-12-09 19:25:00
description: macOS 从 Catalina 起默认 zsh，Linux 大多数发行版仍默认 bash。这篇不站队，按补全、通配、参数展开、数组、历史和提示符生态拆开讲 zsh 在交互层多做了什么、迁移要付什么成本，以及哪些场景不该用 zsh。
categories:
  - 实践
tags:
  - zsh
  - bash
cover: /img/2026/12/zsh-vs-bash.jpg
---

> macOS 从 Catalina 起把默认 shell 换成了 zsh，Linux 大多数发行版仍然默认 bash。这件事经常被简化成「macOS 好看、Linux 保守」，但真正的原因在别处：**默认 shell 要服务脚本和可移植性，而 zsh 的优势几乎全在交互层**。
>
> 这篇不站队，按补全、通配、参数展开、数组、历史和提示符生态逐项拆开：zsh 到底多做了什么、bash 5 已经补上了哪些、迁移要付什么成本，以及哪些场景应该继续用 bash 或 POSIX sh。

## 1. 结论先行

| 维度 | zsh | bash | 实际影响 |
| --- | --- | --- | --- |
| 补全系统 | `compsys`：上下文补全、菜单选择、`_arguments` 自定义 | `bash-completion`，能力和可编程性弱一档 | 复杂命令（`git`、`ssh`、`docker`）少查文档 |
| 通配 | `extended_glob`、排除、限定符（大小/时间/类型） | `globstar` + `extglob`，没有限定符 | 找文件少写 `find` 管道 |
| 参数展开 | `${p:h}`、`${(U)var}`、`${(j:,:)arr}` 等修饰符 | 字符串操作够用，数组/大小写语法更啰嗦 | 少起 `dirname`/`basename`/`tr` 子进程 |
| 数组 | 原生数组、关联数组、切片、`(k)/(v)` | bash 4+ 有数组和关联数组；macOS 的 bash 3.2 没有 | macOS 自带 bash 是硬伤 |
| 历史与钩子 | `SHARE_HISTORY`、`precmd/preexec/chpwd` | `PROMPT_COMMAND`、`trap DEBUG` | 提示符和自动化更干净 |
| 启动成本 | 可轻可重，取决于插件 | 默认更轻 | 全家桶会拖慢启动 |
| 脚本兼容 | 不是 bash 超集 | POSIX 兼容性更好 | 脚本仍应写 `sh`/`bash` |

三句话：

1. **zsh 的优势是交互层的表达力**：补全、通配、参数展开、数组、历史钩子，都是每天敲命令时省时间的地方。
2. **macOS 默认 zsh 是许可证和维护成本的结果，Linux 默认 bash 是脚本生态的结果**；默认值不等于最优解。
3. **正确的分工是交互用 zsh，脚本用 `sh`/`bash`**；把 zsh 当 bash 超集，迟早会在 shebang 和 CI 上踩坑。

## 2. 为什么 macOS 默认 zsh，Linux 大多不是

macOS 在 Catalina（10.15，2019）把默认交互 shell 从 bash 换成了 zsh。原因不神秘：

- 系统自带的 bash 停在 **3.2**。bash 4 开始改用 GPLv3，Apple 不愿意按这个许可证分发新版本，于是干脆不升级。
- zsh 的许可证更宽松，Apple 可以较自由地集成；系统里一直有 `/bin/zsh`。
- macOS 需要的是一个**开箱即用的交互 shell**，而不是给服务器写脚本的 POSIX 解释器。zsh 的补全、通配和提示符能力正好对路。

Linux 这边相反：大多数发行版的启动脚本、安装脚本、CI 镜像、容器基础镜像都默认 bash 或 `sh`。默认 shell 的第一职责是**让脚本可预测地跑**，而不是让交互更舒服。少数发行版（比如 Kali）把默认 shell 换成了 zsh，但那是面向交互用户的取舍，不是通用发行版的常态。

所以「默认」回答的是「谁来保证兼容性」，不是「谁更好用」。你完全可以交互用 zsh、脚本继续写 bash；两者不冲突。

## 3. 补全：zsh 最容易被低估的部分

bash 有 `bash-completion`，日常命令也能补全；zsh 的 `compsys` 强在**可编程**和**上下文**。

```zsh
# 启用补全系统；compinit 只需在交互 shell 里跑一次
autoload -Uz compinit && compinit

# 候选多于一个时用菜单选择，而不是再按一次 Tab
zstyle ':completion:*' menu select

# 补全时忽略大小写，但不改变实际输入
zstyle ':completion:*' matcher-list 'm:{a-z}={A-Z}'

# 按类型分组显示候选，并给每组一个标题
zstyle ':completion:*' group-name ''
zstyle ':completion:*' format '%B%F{blue}%d%f%b'
```

装好之后，`git checkout <TAB>` 补的是分支，`ssh <TAB>` 补的是 `known_hosts` 里的主机，`kill <TAB>` 补的是带命令名的 PID。bash-completion 也能做到大部分，但 zsh 的 `_arguments` 让**自定义命令**的补全更容易写：

```zsh
# 为一个假想的 deploy 命令定义参数补全
_deploy() {
  _arguments \
    '--env[目标环境]:env:(dev staging prod)' \
    '--dry-run[只打印不执行]' \
    '*:service:(api worker scheduler)'
}

# 把函数注册到 deploy 命令上
compdef _deploy deploy
```

这段放到 `~/.zshrc` 或 `fpath` 里的 `_deploy` 文件即可。bash 里要实现同样的效果，需要写 `complete -F` 函数并自己处理 `COMP_WORDS`/`COMP_CWORD`，可读性差不少。

代价是 `compinit` 会扫描补全目录，首次启动有成本；把它放在插件加载之后、只跑一次即可，不要每次 `source ~/.zshrc` 都重复初始化。

## 4. 通配：少写很多 `find`

bash 4 有 `globstar` 和 `extglob`，日常递归够用；zsh 的 `extended_glob` 多出了**排除**和**限定符**，表达力接近一个查询语言。

```zsh
# 打开扩展通配；~ 和 ^ 的排除语法依赖它
setopt extended_glob

# 递归找 Markdown，但排除名字里带 test 的
print -l **/*.md~*test*

# 列出当前目录下所有非 .log 文件
print -l ^*.log

# 按修改时间排序，只取最新的三个
print -l *(om[1,3])

# 只匹配大于 100KB 的普通文件
print -l *(.Lk+100)
```

最后两条在 bash 里通常要 `ls -t | head -3` 或 `find . -size +100k`；zsh 的限定符把「类型、大小、时间、权限」直接写进 glob，不需要再拼管道。

批量改名也更安全：

```zsh
# 加载 zmv；-n 只打印将要执行的命令，不实际改名
autoload -Uz zmv
zmv -n '(*).jpeg' '$1.jpg'

# 确认无误后去掉 -n 真正执行
zmv '(*).jpeg' '$1.jpg'
```

`zmv` 会先检查目标名是否冲突，冲突就整体中止；手写 `for f in *.jpeg; do mv ...` 很容易覆盖同名文件。同类的还有 `zcp`、`zln`，都是 zsh 自带模块，不需要额外安装。

## 5. 参数展开与数组：少起子进程

zsh 的修饰符可以直接从路径里取目录、文件名、扩展名：

```zsh
# 不调用 dirname/basename，直接展开
p=/var/log/nginx/access.log
print ${p:h}   # /var/log/nginx
print ${p:t}   # access.log
print ${p:r}   # /var/log/nginx/access
print ${p:e}   # log
```

bash 的等价写法是 `$(dirname "$p")`、`$(basename "$p")`、`${p%.*}`、`${p##*.}`。一两次无所谓，写循环或提示符时，子进程开销和引号嵌套就会烦人。

字符串和数组的展开也更短：

```zsh
# 大小写、引用、连接、按行/按分隔符切分
name='Hello World'
print ${(U)name}      # HELLO WORLD
print ${(L)name}      # hello world
print ${(q)name}      # 自动加引号，适合拼命令

files=(a.md b.md c.md)
print ${(j:,:)files}  # a.md,b.md,c.md

csv='80,443,8080'
print ${(s:,:)csv}    # 按逗号切成数组
```

数组本身默认从 **1** 开始，这一点和 bash 相反：

```zsh
args=(one two three)
print ${args[1]}      # one
print ${args[2,3]}    # two three
```

关联数组在 macOS 上尤其关键：系统自带 bash 3.2 **没有** `declare -A`，而 zsh 一直有。

```zsh
# 关联数组：key value 交替赋值
typeset -A port
port=(http 80 https 443)

print ${port[http]}   # 80

# (kv) 展开成 key value 交替的列表
for k v in ${(kv)port}; do
  print "$k -> $v"
done

# 只取 key，用逗号连接
print ${(j:,:)${(k)port}}
```

bash 5 在 Linux 上也有这些能力，但语法更长（`${!port[@]}`、`${port[$k]}`），而且 macOS 默认的 bash 3.2 直接不支持。**如果你在 macOS 上写交互脚本，zsh 不是锦上添花，而是补上了系统 bash 缺的那一代功能。**

## 6. 交互细节：历史、纠错、钩子

zsh 的选项系统把很多「shell 应该顺手做的事」变成了开关：

```zsh
# 命令拼错时提示纠正，而不是直接报 command not found
setopt correct

# 输入目录名直接 cd，不用每次敲 cd
setopt AUTO_CD

# 允许在交互命令行里写 # 注释
setopt INTERACTIVE_COMMENTS

# 多个终端共享历史，并忽略重复/空格开头的命令
setopt SHARE_HISTORY
setopt HIST_IGNORE_ALL_DUPS
setopt HIST_IGNORE_SPACE
HISTSIZE=50000
SAVEHIST=50000
```

历史钩子也更结构化。bash 用 `PROMPT_COMMAND` 和 `trap DEBUG` 拼，zsh 直接提供 `precmd`、`preexec`、`chpwd` 三个钩子，并且可以用 `add-zsh-hook` 挂多个函数，不用互相覆盖：

```zsh
# 注册一个命令执行前的钩子，打印开始时间
autoload -Uz add-zsh-hook
my_preexec() {
  print -P "%F{244}→ $1%f"
}
add-zsh-hook preexec my_preexec
```

还有两个 zsh 特有的快捷方式：

```zsh
# =cmd 展开成命令的绝对路径，排查 PATH 时很有用
print =ls

# ^old^new 把上一条命令里的 old 替换成 new 再执行
^git status^git log^
```

bash 也有 `!!`、`!$` 和 `^old^new`，但 `=cmd` 是 zsh 独有的；`print =python3` 能直接告诉你当前解析到哪个二进制，比 `which` 更贴合 shell 的实际查找规则。

## 7. 提示符和插件生态

zsh 的提示符生态是它最显眼的部分：Powerlevel10k、Starship、Oh My Zsh、zsh-autosuggestions、zsh-syntax-highlighting、fzf、zoxide，基本都优先支持 zsh。

- **Powerlevel10k**：segment 化提示符、git 状态、instant prompt；配置项多，但默认的 lean/classic 已经够用。
- **Starship**：跨 shell，bash/zsh/fish 都能用；如果你经常在不同 shell 之间切换，它比 p10k 更统一。
- **Oh My Zsh**：插件和主题的合集，胜在省事；装太多插件会拖慢启动。
- **zsh-autosuggestions / zsh-syntax-highlighting**：一个从历史里给灰色建议，一个实时标红不存在的命令；这两个是 zsh 生态里最实用的插件。

但要说清楚：**提示符是观感，不是 zsh 的核心优势**。每天真正省时间的是补全、历史、通配和参数展开；p10k 只是把这些能力显示出来。一个启动要 500ms 的「全家桶」zsh，交互体验未必比一个只装补全和 autosuggestions 的轻量 zsh 好。

bash 这边也有 bash-it、ble.sh，Starship 也能用；但 autosuggestions 和 syntax-highlighting 这类插件在 zsh 里更原生，配置成本更低。

## 8. 迁移成本：别把 `.bashrc` 整个搬过去

安装本身很简单：

```bash
# Debian/Ubuntu
sudo apt install zsh

# Fedora
sudo dnf install zsh

# Arch
sudo pacman -S zsh

# macOS：系统自带 zsh，想要新版再用 Homebrew
brew install zsh
```

切换默认 shell：

```bash
# 确认 zsh 在 /etc/shells 里，再 chsh
chsh -s "$(command -v zsh)"
```

macOS 用 Homebrew 装的 zsh 不在 `/etc/shells` 里时，`chsh` 会拒绝；需要先把它加进去（要 sudo），或者直接用系统自带的 `/bin/zsh`。

启动文件也别混：

| shell | 登录时 | 交互时 |
| --- | --- | --- |
| zsh | `.zshenv` → `.zprofile` → `.zshrc` → `.zlogin` | `.zshenv` → `.zshrc` |
| bash | `.bash_profile` / `.profile` | `.bashrc` |

最常见的迁移事故是把 `.bashrc` 直接 `source` 进 `.zshrc`：

- `shopt`、`complete`、`BASH_SOURCE`、`BASH_REMATCH` 这些 bash 内建在 zsh 里不存在。
- bash 的数组从 0 开始，zsh 从 1 开始；同一段 `for` 循环可能取错元素。
- 两套配置都改 `PATH`，很容易出现重复目录。
- 有些工具只在交互 shell 里初始化（nvm、conda、sdkman），迁移时要确认它们仍然在 `PATH` 上。

脚本层面，记住一句话：**zsh 不是 bash 的超集**。给 zsh 写脚本就写 `#!/usr/bin/env zsh`；给服务器/CI 写脚本就用 `#!/bin/sh` 或 `#!/usr/bin/env bash`。bash 的 `set -euo pipefail` 在 zsh 里对应的是：

```zsh
# zsh 的严格模式选项
setopt ERR_EXIT
setopt NO_UNSET
setopt PIPE_FAIL
```

但更稳妥的做法是：**交互用 zsh，脚本用 sh/bash**，不要让脚本依赖用户本机的 zsh 版本和配置。

## 9. 什么情况下不值得换

| 场景 | 建议 | 原因 |
| --- | --- | --- |
| 本机日常交互 | zsh | 补全、通配、历史、提示符收益最大 |
| 远程服务器 | 有 zsh 就用，没有就 bash | 不能假设服务器装了 zsh |
| Shell 脚本 | `sh` 或 `bash` | 可移植性优先，zsh 不是 POSIX |
| CI / 容器 | `sh` | 基础镜像通常只有 sh/bash |
| macOS | zsh | 系统默认，开箱即用 |
| Linux 桌面 | zsh 可选 | 默认 bash 也能用，收益看交互频率 |
| 团队统一环境 | 跟随团队 | 配置和脚本的一致性比个人偏好重要 |

另外几类明确不建议硬上的情况：

- 只跑脚本、不交互的机器：zsh 的交互优势用不上，反而多一层启动配置。
- 严格 POSIX 环境：`/bin/sh` 才是唯一保证。
- 必须兼容 bash 工具链的项目：`bash-completion` 脚本、`BASH_SOURCE` 钩子、`shopt` 行为，迁移成本高于收益。
- 资源很小的容器：插件和提示符会占内存/启动时间。
- 安全要求高的环境：第三方插件会执行任意代码，装之前要审。

## 10. 重点总结

1. **zsh 赢在交互，不赢在脚本**：补全、通配、参数展开、数组、历史和提示符钩子，都是每天敲命令时省时间的地方。
2. **macOS 默认 zsh 是许可证和维护成本的结果**：系统 bash 停在 3.2，zsh 补上了关联数组、大小写展开等缺失能力。
3. **Linux 默认 bash 是脚本生态的结果**：默认 shell 首先要保证脚本可预测，不代表 bash 在交互上更好。
4. **zsh 的补全和通配是可编程的**：`_arguments`、`compdef`、`extended_glob`、限定符、`zmv`，把很多 `find`/`for`/`dirname` 管道收进 shell。
5. **提示符只是表层**：p10k/Starship/Oh My Zsh 好看，但真正省时间的是补全、历史和参数展开；插件装太多会拖慢启动。
6. **迁移要守住边界**：交互用 zsh，脚本用 `sh`/`bash`；不要 source 整个 `.bashrc`，不要在 CI 里假设 zsh 存在。

## 11. 参考

- [zsh 官方文档](https://zsh.sourceforge.io/Doc/Release/)
- [zsh 扩展语法：`zshexpn`](https://zsh.sourceforge.io/Doc/Release/Expansion.html)
- [zsh 选项：`zshoptions`](https://zsh.sourceforge.io/Doc/Release/Options.html)
- [GNU Bash 手册](https://www.gnu.org/software/bash/manual/)
- [Apple：在 Mac 上使用 zsh 作为默认 shell](https://support.apple.com/guide/terminal/use-zsh-as-default-shell-trml1011/mac)
- [Powerlevel10k](https://github.com/romkatv/powerlevel10k)
- [Oh My Zsh](https://github.com/ohmyzsh/ohmyzsh)
- [zsh-autosuggestions](https://github.com/zsh-users/zsh-autosuggestions)
- [zsh-syntax-highlighting](https://github.com/zsh-users/zsh-syntax-highlighting)
