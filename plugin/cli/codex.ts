// Run directly with Node, once a user: installs Deck into the Codex desktop
// app, uninstalls it, inspects its read-only status, or atomically updates
// the managed copy at `~/.matt-deck/plugin` (ADR-0006, ADR-0008). Codex loads
// its MCP services from the user's own config, never a project's, so the Deck
// service is registered there, started for Codex. Install also generates the
// configure skill as Codex names it, in the user's own Codex skills, and adds
// Deck's hook to the user's own Codex hooks.
import { access, constants, lstat, mkdir, readdir, readFile, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { isUtf8 } from 'node:buffer'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'

import { GENERATED_MARK } from '../kernel/skills.ts'
import { scan } from '../kernel/toml-lines.ts'
import { CODEX_CONFIGURE_SKILL, CODEX_HOOK_TOOL } from '../server/hosts.ts'
import {
  formatCliError,
  handWritten,
  holdsDeckHook,
  hooksIn,
  inspectManagedDir,
  isDeckHook,
  parseCodexArgs,
  POLICY_MARK,
  readIfThere,
  runCodexStatus,
  runCodexUpdate,
  SERVER,
  TABLE,
  unregistered,
} from './codex-managed.ts'

const USAGE = `Usage: node <matt-deck>/cli/codex.ts <install|uninstall|status|update [--version v<version>]>

install：把 Deck 服务注册进 Codex 的用户全局配置 ~/.codex/config.toml，原有内容保留；在 ~/.agents/skills 里生成配置技能 ${CODEX_CONFIGURE_SKILL}，在它旁边写 agents/openai.yaml，让 Codex 只在你用 $${CODEX_CONFIGURE_SKILL} 调用时用它（那里已有一份不是 Deck 写的就不改）；在 ~/.codex/hooks.json 里加上 Deck 的钩子，原有的钩子保留，改之前先备份。装完要在终端里运行一次 codex 信任这个钩子，再重启 Codex 桌面应用。注册和配置技能指向运行 install 的这一份插件，它挪了位置或更新之后要重新运行一次 install；注册里的 node 路径没了之后（例如版本管理器换掉或卸掉了这个版本），也要重新运行一次 install。
uninstall：从 ~/.codex/config.toml 移除 Deck 服务的注册，别的内容不动；移除 Deck 生成的 ${CODEX_CONFIGURE_SKILL} 和 Deck 写的 agents/openai.yaml；从 ~/.codex/hooks.json 移除 Deck 的钩子；绝不触碰 ~/.matt-deck/deck.sqlite，并默认保留 ~/.matt-deck/plugin 托管副本。
status：严格只读诊断当前安装模式（managed/manual/unregistered）、托管副本、Codex 注册、配置技能、钩子与切换残留状态，不写入任何文件、不加锁、不联网。
update：仅在托管副本 ~/.matt-deck/plugin 下执行，按 GitHub Release 校验并原子替换托管副本，绝不改动 ~/.codex/config.toml、~/.codex/hooks.json、配置技能或 ~/.matt-deck/deck.sqlite；可用 --version v<version> 或 MATT_DECK_VERSION 钉选版本。
退出码：0 成功（status 为健康激活态），1 读写/校验/更新失败、status 未注册或存在异常/漂移/残留、要读的文件是一个目录（uninstall 时只算 config.toml 和 hooks.json）、要写的位置写不进去或是链到不存在的文件的链接、要写的位置上面的一级是文件或链到不存在的位置的链接、config.toml 里有不是 UTF-8 的字节、config.toml 里有到文件末尾都没闭合的数组（或内联表、多行字符串）、Deck 服务注册不是 [mcp_servers.matt_deck] 表头的写法、install 时 mcp_servers 写成了内联表、那里已有一份不是 Deck 生成的 ${CODEX_CONFIGURE_SKILL}、hooks.json 读不懂或里有 Deck 改写时会变样的写法，2 参数错误。
`

// The copy of the plugin running install, which the registration and the
// generated skill point at.
const PLUGIN = join(import.meta.dirname, '..')

// The skill install generates: one sentence sending the agent to the
// plugin's configure skill. The comment line marks it as Deck's, so a skill
// of that name someone else wrote is never overwritten or removed.
const configureSkill = `---
name: ${CODEX_CONFIGURE_SKILL}
description: 在 Codex 里首次配置 Matt Deck：为当前项目选定 Task Source 和 Skill Source。
---

${GENERATED_MARK}

读 \`${join(PLUGIN, 'skills', 'configure', 'SKILL.md')}\`，照它的步骤配置当前项目。
`
// Beside it, the policy by which Codex uses the skill only when the user
// calls it: Codex does not read disable-model-invocation in a skill file.
const configurePolicy = `${POLICY_MARK}
policy:
  allow_implicit_invocation: false
`

// Deck's hook: each prompt sent goes to the Deck service's tool as written.
// Codex trusts a hook by its place in the file and the hash of what it says,
// so it is always written the same, and never moved once there.
const HOOK = { type: 'mcp_tool', server: SERVER, tool: CODEX_HOOK_TOOL, input: { prompt: '${prompt}' }, timeout: 10 }

// The hooks as install writes them: Deck's group after the others on
// UserPromptSubmit.
const withDeckHook = (config: Record<string, any>) => ({
  ...config,
  hooks: { ...config.hooks, UserPromptSubmit: [...(config.hooks?.UserPromptSubmit ?? []), { hooks: [HOOK] }] },
})

// The hooks without Deck's: its handler taken out of its group, and the
// group it leaves with no handler; then the event and the hooks it leaves
// empty, unless the hooks before install, `before`, had them.
const withoutDeckHook = (config: Record<string, any>, before: Record<string, any>) => {
  const groups = config.hooks.UserPromptSubmit.flatMap((group: any) =>
    !holdsDeckHook(group)
      ? [group]
      : group.hooks.length === 1
        ? []
        : [{ ...group, hooks: group.hooks.filter((each: any) => !isDeckHook(each)) }],
  )
  const { UserPromptSubmit: _, ...others } = config.hooks
  const hooks =
    groups.length > 0 || before.hooks?.UserPromptSubmit !== undefined ? { ...config.hooks, UserPromptSubmit: groups } : others
  const { hooks: __, ...rest } = config

  return Object.keys(hooks).length > 0 || before.hooks !== undefined ? { ...config, hooks } : rest
}

// Why a file cannot be written where it is, or made there, as a code, and
// the place that stops it; or undefined when it can. A file there is written
// in place, so it must take writing, a link the file it reaches; a file not
// there is made, so the nearest directory that is there must take a new
// entry. A link reaching no file is 'dangling': writing through it would make
// a file elsewhere, which nothing then shows is Deck's. Where the nearest
// place that is there is no directory, it is that place that stops it: a
// 'file', or a link reaching nowhere, 'nowhere'. Asked of a directory, it is
// whether entries can be made in it, removed or renamed. Checked before Deck
// writes anything, so that a run stopping for it leaves everything as it was.
const unwritable = async (path: string): Promise<{ why: string; at: string } | undefined> => {
  const there = await lstat(path).catch(() => undefined)
  if (there?.isSymbolicLink() && (await stat(path).catch(() => undefined)) === undefined) {
    return { why: 'dangling', at: path }
  }
  let reached = path
  if (there === undefined) {
    do {
      reached = dirname(reached)
    } while ((await lstat(reached).catch(() => undefined)) === undefined)
    const reaches = await stat(reached).catch(() => undefined)
    if (reaches === undefined) {
      return { why: 'nowhere', at: reached }
    }
    if (!reaches.isDirectory()) {
      return { why: 'file', at: reached }
    }
  }
  try {
    await access(reached, constants.W_OK)
  } catch (error: any) {
    return { why: error.code ?? String(error), at: path }
  }
}

const writeJson = (path: string, value: object) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`)

const parsed = parseCodexArgs(process.argv.slice(2))

if (parsed.command === 'invalid') {
  process.stderr.write(USAGE)
  process.exitCode = 2
} else if (parsed.command === 'status') {
  try {
    const result = await runCodexStatus(PLUGIN)
    process.stdout.write(result.output)
    process.exitCode = result.exitCode
  } catch (error) {
    process.stderr.write(`${formatCliError(error)}\n`)
    process.exitCode = 1
  }
} else if (parsed.command === 'update') {
  try {
    const result = await runCodexUpdate({
      pluginDir: PLUGIN,
      ...(parsed.version === undefined ? {} : { versionFlag: parsed.version }),
    })
    if (result.stdout) {
      process.stdout.write(result.stdout)
    }
    if (result.stderr) {
      process.stderr.write(result.stderr)
    }
    process.exitCode = result.exitCode
  } catch (error) {
    process.stderr.write(`${formatCliError(error)}\n`)
    process.exitCode = 1
  }
} else {
  const action = parsed.command
  try {
    const config = join(homedir(), '.codex', 'config.toml')
    const configBytes = await readIfThere(config)
    const before = configBytes?.toString('utf8')
    const kept = unregistered(before ?? '')
    const skillDir = join(homedir(), '.agents', 'skills', CODEX_CONFIGURE_SKILL)
    const skill = (await readIfThere(join(skillDir, 'SKILL.md')))?.toString('utf8')
    const isOurs = skill?.includes(GENERATED_MARK) === true
    const policyFile = join(skillDir, 'agents', 'openai.yaml')
    // A policy there that Deck did not write is the person's: install and
    // uninstall leave it as it is.
    const policy = (await readIfThere(policyFile))?.toString('utf8')
    const isOurPolicy = policy?.includes(POLICY_MARK) === true
    const isTheirPolicy = policy !== undefined && !isOurPolicy
    const hooksFile = join(homedir(), '.codex', 'hooks.json')
    const backup = `${hooksFile}.before-matt-deck`
    const hooksBytes = await readIfThere(hooksFile)
    const hooks = hooksIn(hooksBytes)
    const isHooked = typeof hooks !== 'string' && hooks.hooks?.UserPromptSubmit?.some(holdsDeckHook) === true

    const handwritten = handWritten(kept)
    // The files read that are directories: no one's file, Deck's least of
    // all. Install stops for any of them; uninstall for the config or the
    // hooks, and leaves the skill or the policy where it is.
    const skillFile = join(skillDir, 'SKILL.md')
    const directories: string[] = []
    for (const path of [config, skillFile, policyFile, hooksFile]) {
      if ((await stat(path).catch(() => undefined))?.isDirectory() === true) {
        directories.push(path)
      }
    }
    const stoppingDirectory = directories.find(path => action === 'install' || path === config || path === hooksFile)
    // A value open at the end takes in all after it, a registration there
    // too: Deck cannot tell what the config holds, and Codex cannot read it.
    const isUnclosed = scan((before ?? '').split(/\r?\n/)).isOpen

    // What install does with the hooks: a backup already there moves aside
    // unless it holds the hooks as they are, as an install that failed after
    // backing them up leaves it; that one is this install's backup already.
    const left = await lstat(backup).catch(() => undefined)
    const beforeBytes = left === undefined ? undefined : await readFile(backup).catch(() => Buffer.alloc(0))
    const isLeft = left !== undefined && !(hooksBytes !== undefined && left.isFile() && hooksBytes.equals(beforeBytes!))
    // What uninstall does with them. Unchanged since install, the hooks are
    // as they were before it: the backup, as written, and the backup goes.
    // Changed, they lose Deck's hook alone, and the backup stays. A backup
    // that holds no hooks Deck handles, or cannot be read at all, a link
    // reaching no file among them, is not what install wrote: the hooks are
    // taken for changed, and it stays as it is. With no backup, nothing shows
    // the file is Deck's: there may have been none before install, or one
    // whose backup is gone since, or Deck's hook was written in by hand. The
    // file stays, without Deck's hook.
    const beforeHooks = beforeBytes === undefined ? 'unreadable' : hooksIn(beforeBytes)
    const isRestored = typeof beforeHooks !== 'string' && typeof hooks !== 'string' && JSON.stringify(withDeckHook(beforeHooks)) === JSON.stringify(hooks)

    // Every place the run writes, makes or removes a file in, as it will.
    // Uninstall takes the policy's directory with it when nothing else is in
    // it, unless it is a link.
    const agentsGoes =
      isOurPolicy && !(await lstat(dirname(policyFile))).isSymbolicLink() && (await readdir(dirname(policyFile))).length === 1
    const touched =
      action === 'install'
        ? [config, skillFile, ...(isTheirPolicy ? [] : [policyFile]), ...(isHooked ? [] : [hooksFile, ...(isLeft || (hooksBytes !== undefined && left === undefined) ? [dirname(backup)] : [])])]
        : [
            ...(before !== undefined && kept !== before ? [config] : []),
            ...(isOurPolicy ? [dirname(policyFile)] : []),
            ...(isOurPolicy && agentsGoes ? [skillDir] : []),
            ...(isOurs ? [skillDir] : []),
            ...(isOurs &&
            !(await lstat(skillDir)).isSymbolicLink() &&
            (await readdir(skillDir)).every(entry => entry === 'SKILL.md' || (entry === 'agents' && agentsGoes))
              ? [dirname(skillDir)]
              : []),
            ...(isHooked ? [hooksFile, ...(isRestored ? [dirname(backup)] : [])] : []),
          ]
    let blocked: { why: string; at: string } | undefined
    for (const path of touched) {
      blocked = await unwritable(path)
      if (blocked !== undefined) {
        break
      }
    }

    if (stoppingDirectory !== undefined) {
      process.stderr.write(
        `${stoppingDirectory} 是一个目录，不是文件，没有${action === 'install' ? '安装' : '卸载'}，什么都没改。挪走它之后再运行一次 ${action}。\n`,
      )
      process.exitCode = 1
    } else if (configBytes !== undefined && !isUtf8(configBytes)) {
      // Deck writes the config back as text: a byte that is not UTF-8,
      // decoded, would come back as another.
      process.stderr.write(
        `${config} 里有不是 UTF-8 的字节，Deck 改写它时会把这些字节换掉，没有${action === 'install' ? '安装' : '卸载'}，什么都没改。改好它之后再运行一次 ${action}。\n`,
      )
      process.exitCode = 1
    } else if (isUnclosed) {
      process.stderr.write(
        `${config} 里有没闭合的数组、内联表或多行字符串，Codex 读不了这份配置，没有${action === 'install' ? '安装' : '卸载'}，什么都没改。补上之后再运行一次 ${action}。\n`,
      )
      process.exitCode = 1
    } else if (handwritten === 'registration') {
      process.stderr.write(
        `${config} 里的 Deck 服务注册不是 Deck 认得的写法（Deck 只认单独一行的 [${TABLE}] 表头和它下面的子表，不认 [mcp_servers] 下的 ${SERVER} = { ... }、带空格或引号的表头、点分键或内联表），没有${action === 'install' ? '安装' : '卸载'}，什么都没改。把它改成 [${TABLE}] 表头或者删掉之后，再运行一次 ${action}。\n`,
      )
      process.exitCode = 1
    } else if (action === 'install' && handwritten === 'inline') {
      process.stderr.write(
        `${config} 里的 mcp_servers 写成了内联表（mcp_servers = { ... }），Deck 没法在它下面加上自己的注册，没有安装，什么都没改。把它改成 [mcp_servers.<名字>] 这样的表之后，再运行一次 install。\n`,
      )
      process.exitCode = 1
    } else if (typeof hooks === 'string') {
      const problem = hooks === 'unreadable' ? '不是 Deck 能读懂的钩子文件' : '里有 Deck 改写时会变样的写法（超出双精度的数、1.0 或 1e400 这样重写后写法会变的数、重复的键、\\u0041、\\/ 这样重写后会变样的转义，或没有全部按数值升序排在最前面的像序号的键）'
      process.stderr.write(
        `${hooksFile} ${problem}，没有${action === 'install' ? '安装' : '卸载'}，什么都没改。改好它之后再运行一次 ${action}。\n`,
      )
      process.exitCode = 1
    } else if (action === 'install' && skill !== undefined && !isOurs) {
      process.stderr.write(
        `${skillDir} 里已有一份不是 Deck 生成的技能 ${CODEX_CONFIGURE_SKILL}，没有安装，什么都没改。移走它之后再运行一次 install。\n`,
      )
      process.exitCode = 1
    } else if (blocked !== undefined) {
      const { why, at } = blocked
      const [problem, fix] = {
        dangling: ['是一个链接，链到的文件不存在', '换成文件或者删掉它'],
        file: ['是一个文件，不是目录', '挪走它或者换成目录'],
        nowhere: ['是一个链接，链到的位置不存在', '挪走它或者换成目录'],
      }[why] ?? [`写不进去（${why}）`, '改好权限']
      process.stderr.write(`${at} ${problem}，没有${action === 'install' ? '安装' : '卸载'}，什么都没改。${fix}之后再运行一次 ${action}。\n`)
      process.exitCode = 1
    } else if (action === 'install') {
      // The node registered is the first on install's PATH that is the node
      // running it, by the path found there: a package manager's link to it
      // outlives an upgrade, the versioned path the link reaches does not.
      // Node gives its own path with the links resolved. Only an absolute
      // entry: Codex starts the service from elsewhere.
      let node = process.execPath
      for (const dir of (process.env.PATH ?? '').split(delimiter)) {
        if (isAbsolute(dir) && (await realpath(join(dir, 'node')).catch(() => undefined)) === process.execPath) {
          node = join(dir, 'node')
          break
        }
      }
      // A JSON string is a TOML basic string. Deck's lines take the first line
      // ending in the config besides its registration, LF when there is none.
      const launch = [join(PLUGIN, 'server', 'main.ts'), '--host', 'codex']
      const eol = kept.match(/\r?\n/)?.[0] ?? '\n'
      const table = `[${TABLE}]${eol}command = ${JSON.stringify(node)}${eol}args = [${launch.map(arg => JSON.stringify(arg)).join(', ')}]${eol}`
      const gap = kept === '' ? '' : kept.endsWith('\n') ? eol : `${eol}${eol}`
      await mkdir(dirname(config), { recursive: true })
      await writeFile(config, `${kept}${gap}${table}`)
      await mkdir(skillDir, { recursive: true })
      await writeFile(join(skillDir, 'SKILL.md'), configureSkill)
      if (!isTheirPolicy) {
        await mkdir(dirname(policyFile), { recursive: true })
        await writeFile(policyFile, configurePolicy)
      }
      let moved: string | undefined
      if (!isHooked) {
        // The backup is the hooks before this install. One left there, an
        // earlier uninstall's or left when Deck's hook was taken out by hand,
        // may hold the only copy of the person's hooks: it moves first to the
        // first numbered name no file has.
        if (isLeft) {
          let n = 1
          while ((await lstat(`${backup}.${n}`).catch(() => undefined)) !== undefined) {
            n++
          }
          moved = `${backup}.${n}`
          await rename(backup, moved)
        }
        // The backup is open to whom the hooks are, and to no one more. One
        // left holding the hooks as they are is written already, and stays
        // as it is.
        if (hooksBytes !== undefined && (left === undefined || isLeft)) {
          await writeFile(backup, hooksBytes, { mode: (await stat(hooksFile)).mode & 0o777 })
        }
        await writeJson(hooksFile, withDeckHook(hooks))
        // Codex keeps trust by a hook's place in the file and its content,
        // and the hook written in may sit where none was trusted: the calls
        // received before no longer tell that it runs. Failing to forget them
        // fails no install, the hook written in already: the Pane says why
        // the local state cannot be read.
        try {
          const { forgetHookCalls } = await import('../kernel/hook.ts')
          forgetHookCalls(homedir())
        } catch {}
      }
      const hooked = isHooked
        ? `Deck 的钩子已经在 ${hooksFile} 里，没有改动。`
        : `${moved === undefined ? '' : `之前留下的备份 ${backup} 已挪到 ${moved}。`}已在 ${hooksFile} 里加上 Deck 的钩子${hooksBytes === undefined ? '' : `，原来的文件备份在 ${backup}`}。`
      process.stdout.write(
        `已把 Deck 服务注册进 ${config}。\n已生成配置技能 ${join(skillDir, 'SKILL.md')}，在 Codex 里用 $${CODEX_CONFIGURE_SKILL} 调用。\n${isTheirPolicy ? `${policyFile} 不是 Deck 写的，没有改它，Codex 照它决定什么时候用这个技能。` : `已在它旁边写了 ${policyFile}，Codex 只在你发 $${CODEX_CONFIGURE_SKILL} 时用这个技能。`}\n${hooked}\n接下来两步：在终端里运行一次 codex，在钩子审查里信任 Deck 的钩子；再重启 Codex 桌面应用。之后每个 Session 的标签页菜单里出现 Matt Deck，发出的 $implement 会登记占用。\n注册和配置技能指向的是 ${PLUGIN} 这一份插件，它挪了位置或更新之后要重新运行一次 install。\n注册里的 node 是 ${node}，即 config.toml 里的 command；这个路径没了之后（例如版本管理器换掉或卸掉了这个版本），Codex 起不来 Deck 服务、Pane 打不开，要重新运行一次 install。\n`,
      )
    } else {
      if (before === undefined || kept === before) {
        process.stdout.write(`${config} 里没有 Deck 服务的注册，没有改动。\n`)
      } else {
        await writeFile(config, kept)
        process.stdout.write(`已从 ${config} 移除 Deck 服务的注册。\n`)
      }
      if (isOurPolicy) {
        await rm(policyFile)
        if (agentsGoes) {
          await rmdir(dirname(policyFile))
        }
        process.stdout.write(`已移除 Deck 写的 ${policyFile}。\n`)
      } else if (isTheirPolicy) {
        process.stdout.write(`${policyFile} 不是 Deck 写的，没有动它。\n`)
      } else if (directories.includes(policyFile)) {
        process.stdout.write(`${policyFile} 是一个目录，没有动它。\n`)
      }
      if (isOurs) {
        // Only the file Deck generated goes. The directory goes after it
        // when nothing else is in it, unless it is a link: the link, and
        // what it reaches, are not Deck's.
        await rm(skillFile)
        if ((await readdir(skillDir)).length === 0 && !(await lstat(skillDir)).isSymbolicLink()) {
          await rmdir(skillDir)
        }
        process.stdout.write(`已移除 Deck 生成的配置技能 ${join(skillDir, 'SKILL.md')}。\n`)
      } else if (skill !== undefined) {
        process.stdout.write(`${skillDir} 不是 Deck 生成的，没有动它。\n`)
      } else if (directories.includes(skillFile)) {
        process.stdout.write(`${skillFile} 是一个目录，没有动它。\n`)
      }
      if (isHooked) {
        if (isRestored) {
          await writeFile(hooksFile, beforeBytes!)
          await rm(backup)
        } else {
          await writeJson(hooksFile, withoutDeckHook(hooks, typeof beforeHooks === 'string' ? {} : beforeHooks))
        }
        process.stdout.write(`已从 ${hooksFile} 移除 Deck 的钩子。\n`)
      }
      // A backup uninstall leaves, the hooks changed since install or gone,
      // is said, so the person can give back the hooks before install.
      if ((await lstat(backup).catch(() => undefined)) !== undefined) {
        process.stdout.write(`安装前的钩子文件备份留在 ${backup}，没有删。\n`)
      }
      // Managed copy is preserved by default; uninstall never removes it or
      // `~/.matt-deck/deck.sqlite` (ADR-0008). Only claim it is Deck's managed
      // copy when ownership inspection validates it.
      const managedDir = join(homedir(), '.matt-deck', 'plugin')
      const managedInfo = await inspectManagedDir(managedDir)
      if (managedInfo.state === 'valid') {
        process.stdout.write(
          `托管副本保留在 ${managedDir}，没有删除；如需清理可手动删除该目录，且不会影响本机状态 ${join(homedir(), '.matt-deck', 'deck.sqlite')}。\n`,
        )
      }
    }
  } catch (error) {
    process.stderr.write(`${formatCliError(error)}\n`)
    process.exitCode = 1
  }
}
