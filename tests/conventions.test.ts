// Rules of this repository that a mistake would break without another test
// noticing.
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

const REPO = join(import.meta.dirname, '..')
const execFileAsync = promisify(execFile)
const HAN_PATTERN = /[\u4e00-\u9fff]/

const walkTsFiles = async (
  rootDir: string,
  relPrefix: string,
  includeTests: boolean,
): Promise<{ fullPath: string; relPath: string; text: string }[]> => {
  const results: { fullPath: string; relPath: string; text: string }[] = []
  const walk = async (dir: string, relDir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || rel === '.claude-plugin/types') continue
        await walk(join(dir, entry.name), rel)
      } else if (
        /\.(?:ts|tsx)$/.test(entry.name) &&
        !entry.name.endsWith('.d.ts') &&
        (includeTests || !/\.(?:test|spec)\.[^./]+$/i.test(entry.name))
      ) {
        const fullPath = join(dir, entry.name)
        const relPath = relPrefix === '' ? rel : `${relPrefix}/${rel}`
        results.push({ fullPath, relPath, text: await readFile(fullPath, 'utf8') })
      }
    }
  }
  await walk(rootDir, '')
  return results
}

const parseSourceFile = (relPath: string, sourceText: string): ts.SourceFile =>
  ts.createSourceFile(
    relPath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    relPath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )

// The repository is public. `.githooks/pre-push` reads the same paths.
test('no tracked file holds a path of the machine it was written on', async () => {
  const found = await execFileAsync('git', ['grep', '-nIE', '-f', '.githooks/private-paths', '--', '.'], {
    cwd: REPO,
  }).then(
    ({ stdout }) => stdout,
    // git grep exits 1 when nothing matches.
    (error: any) => {
      if (error.code !== 1) throw error
      return ''
    },
  )

  assert.equal(found, '')
})

// The Mod runs in the Host and the kernel in the Deck service, on Node: all
// the Mod shares with the rest of the plugin is the shape of the answers.
test('the Mod takes only types from outside plugin/hooks', async () => {
  const hooks = join(REPO, 'plugin', 'hooks')

  for (const file of (await readdir(hooks)).filter(name => /\.tsx?$/.test(name))) {
    const imports = (await readFile(join(hooks, file), 'utf8')).match(/^import\s(?:[^'"]*?from\s+)?'\.\.\/[^']*'/gm) ?? []

    assert.deepEqual(imports.filter(statement => !statement.startsWith('import type ')), [], file)
  }
})

// Shell scripts under scripts/ and git hooks under .githooks/ must be executable
// and parse cleanly under POSIX `sh -n`.
test('all shell scripts under scripts/ and .githooks/ pass POSIX sh -n syntax check and are executable', async () => {
  const scriptsDir = join(REPO, 'scripts')
  const shellScripts = (await readdir(scriptsDir)).filter(name => name.endsWith('.sh')).sort()
  assert.ok(shellScripts.length > 0, 'expected at least one shell script under scripts/')

  const hooksDir = join(REPO, '.githooks')
  const hookScripts = (await readdir(hooksDir)).filter(name => name !== 'private-paths').sort()
  assert.ok(hookScripts.length >= 2, 'expected pre-push and commit-msg under .githooks/')

  for (const fullPath of [
    ...shellScripts.map(name => join(scriptsDir, name)),
    ...hookScripts.map(name => join(hooksDir, name)),
  ]) {
    const info = await stat(fullPath)
    assert.notEqual(info.mode & 0o111, 0, `expected executable bit on ${fullPath}`)
    await execFileAsync('sh', ['-n', fullPath])
  }
})

test('.githooks/commit-msg accepts English subjects and rejects Chinese subjects or private machine paths', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'deck-commit-msg-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const hook = join(REPO, '.githooks', 'commit-msg')

  const okMsg = join(dir, 'ok.txt')
  await writeFile(okMsg, 'Guard setup decisions in typed kernel API (#184)\n\n# 注释行里的中文忽略\n', 'utf8')
  await execFileAsync(hook, [okMsg])

  const zhSubject = join(dir, 'zh.txt')
  await writeFile(zhSubject, '中文提交标题 (#184)\n', 'utf8')
  await assert.rejects(execFileAsync(hook, [zhSubject]), /commit subject must be in English/)

  const privateMsg = join(dir, 'private.txt')
  const privateSample = ['/', 'Users', '/', 'someone', '/repo'].join('')
  await writeFile(privateMsg, `Fix path leak\n\nTouched ${privateSample}\n`, 'utf8')
  await assert.rejects(execFileAsync(hook, [privateMsg]), /private machine path/)
})

// Error constructors whose `message` sits at argument index 1 (`(kind, message)`).
const SECOND_ARG_MESSAGE_ERRORS = new Set(['TaskSourceError', 'SkillSourceError'])

const findChineseErrorMessages = (relPath: string, sourceText: string): string[] => {
  const sourceFile = parseSourceFile(relPath, sourceText)
  const violations: string[] = []

  const checkExpression = (expr: ts.Expression, calleeName: string): void => {
    let found = false
    const visitExpr = (node: ts.Node): void => {
      if (found) return
      if (
        (ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) ||
          ts.isTemplateTail(node)) &&
        HAN_PATTERN.test(node.text)
      ) {
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
        violations.push(`${relPath}:${line + 1}: ${calleeName}(...) contains Chinese in Error message`)
        found = true
        return
      }
      ts.forEachChild(node, visitExpr)
    }
    visitExpr(expr)
  }

  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
      const callee = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : undefined
      if (callee !== undefined && /^(?:[A-Z][A-Za-z0-9_]*)?Error$/.test(callee)) {
        const argIndex = SECOND_ARG_MESSAGE_ERRORS.has(callee) ? 1 : 0
        const messageArg = node.arguments?.[argIndex]
        if (messageArg !== undefined) {
          checkExpression(messageArg, callee)
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return violations
}

// Thrown Error messages are read by agents and programs and must stay in
// English; human-facing Chinese belongs in CLI output or CliError's second
// `display` argument.
test('plugin source files keep thrown Error messages in English', async () => {
  const files = await walkTsFiles(join(REPO, 'plugin'), 'plugin', false)
  const violations = files.flatMap(file => findChineseErrorMessages(file.relPath, file.text))
  assert.deepEqual(violations, [])
})


test('Chinese Error message detector catches Error, custom subclasses, and complex expressions while ignoring comments and CliError display', () => {
  const sample = `
    // throw new Error("注释里的中文不应报警")
    /* new TypeError('块注释中文') */
    const ok1 = new Error('English error')
    const ok2 = new CliError('English message', '给人看的中文展示')
    const ok3 = new TaskSourceError('failed', 'English failure')
    const ok4 = new SkillSourceError('missing', 'English skill error')
    const ok5 = formatCliError('中文参数不是错误构造器')

    const bad1 = new Error('原生错误中文')
    const bad2 = Error('无new调用中文')
    const bad3 = new TypeError(cond ? '三元分支中文' : 'ok')
    const bad4 = new CliError('第一个参数中文', '展示中文')
    const bad5 = new TaskSourceError('failed', err ?? '第二参数中文')
    const bad6 = new SkillSourceError('missing', \`模板嵌套 \${\`ok\`} 中文\`)
  `

  assert.deepEqual(findChineseErrorMessages('plugin/sample.ts', sample), [
    'plugin/sample.ts:10: Error(...) contains Chinese in Error message',
    'plugin/sample.ts:11: Error(...) contains Chinese in Error message',
    'plugin/sample.ts:12: TypeError(...) contains Chinese in Error message',
    'plugin/sample.ts:13: CliError(...) contains Chinese in Error message',
    'plugin/sample.ts:14: TaskSourceError(...) contains Chinese in Error message',
    'plugin/sample.ts:15: SkillSourceError(...) contains Chinese in Error message',
  ])
})

// Behavioral tests validate the kernel only through its public seams (`deck_*`
// MCP tools, the Mod harness, the fake Codex Host, and CLI/script entrypoints),
// never by importing runtime values from `plugin/kernel/*` directly.
test('behavioral tests go through the public seams and never import runtime values from plugin/kernel', async () => {
  const testFiles = [
    ...(await walkTsFiles(join(REPO, 'tests'), 'tests', true)).filter(f => f.relPath.endsWith('.test.ts')),
    {
      fullPath: join(REPO, 'plugin', 'hooks', 'register.test.tsx'),
      relPath: 'plugin/hooks/register.test.tsx',
      text: await readFile(join(REPO, 'plugin', 'hooks', 'register.test.tsx'), 'utf8'),
    },
  ]
  const violations: string[] = []

  for (const file of testFiles) {
    const sf = parseSourceFile(file.relPath, file.text)
    const visit = (node: ts.Node): void => {
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        /(?:^|\/)kernel\//.test(node.moduleSpecifier.text) &&
        node.importClause?.isTypeOnly !== true
      ) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
        violations.push(`${file.relPath}:${line + 1}: runtime import of ${node.moduleSpecifier.text}`)
      }
      if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length > 0 &&
        ts.isStringLiteral(node.arguments[0]!) &&
        /(?:^|\/)kernel\//.test(node.arguments[0]!.text)
      ) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
        violations.push(`${file.relPath}:${line + 1}: dynamic import of ${node.arguments[0]!.text}`)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  assert.deepEqual(violations, [])
})


// Code comments are read by agents and developers and must stay in English.
test('code comments across plugin, scripts, and tests stay in English', async () => {
  const files = [
    ...(await walkTsFiles(join(REPO, 'plugin'), 'plugin', true)),
    ...(await walkTsFiles(join(REPO, 'scripts'), 'scripts', true)),
    ...(await walkTsFiles(join(REPO, 'tests'), 'tests', true)),
  ]
  const violations: string[] = []

  for (const file of files) {
    const sf = parseSourceFile(file.relPath, file.text)
    // Collect literal node spans so comments inside fixture template strings are ignored.
    const literalSpans: [number, number][] = []
    const collectLiterals = (node: ts.Node): void => {
      if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateExpression(node) ||
        ts.isRegularExpressionLiteral(node)
      ) {
        literalSpans.push([node.getStart(sf), node.getEnd()])
        return
      }
      ts.forEachChild(node, collectLiterals)
    }
    collectLiterals(sf)
    const inLiteral = (pos: number): boolean => literalSpans.some(([start, end]) => pos >= start && pos < end)

    const isTestFile = file.relPath.startsWith('tests/') || /\.(?:test|spec)\.[^./]+$/i.test(file.relPath)
    const seen = new Set<number>()
    const checkRanges = (ranges: ts.CommentRange[] | undefined): void => {
      for (const range of ranges ?? []) {
        if (seen.has(range.pos) || inLiteral(range.pos)) continue
        seen.add(range.pos)
        const slice = file.text.slice(range.pos, range.end)
        if (!HAN_PATTERN.test(slice)) continue
        // Production comments must contain no CJK characters at all; UI test
        // comments may quote short Chinese UI labels inside an English sentence,
        // never write comments in Chinese.
        if (!isTestFile || !/[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(slice)) {
          const { line } = sf.getLineAndCharacterOfPosition(range.pos)
          violations.push(`${file.relPath}:${line + 1}: Chinese in code comment`)
        }
      }
    }

    const visit = (node: ts.Node): void => {
      checkRanges(ts.getLeadingCommentRanges(file.text, node.getFullStart()))
      checkRanges(ts.getTrailingCommentRanges(file.text, node.getEnd()))
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  assert.deepEqual(violations, [])
})


// String language follows the reader: MCP tool descriptions and kernel
// failure/diagnostic strings are read by agents and programs in English, while
// human-facing CLI USAGE text is in Chinese.
test('MCP tool descriptions and kernel strings stay in English while CLI USAGE help is in Chinese', async () => {
  const violations: string[] = []

  // 1. MCP tool & schema `description` properties in plugin/server/main.ts
  const serverPath = 'plugin/server/main.ts'
  const serverText = await readFile(join(REPO, serverPath), 'utf8')
  const serverSf = parseSourceFile(serverPath, serverText)
  const visitServer = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      ((ts.isIdentifier(node.name) && node.name.text === 'description') ||
        (ts.isStringLiteral(node.name) && node.name.text === 'description'))
    ) {
      const initText = node.initializer.getText(serverSf)
      if (HAN_PATTERN.test(initText)) {
        const { line } = serverSf.getLineAndCharacterOfPosition(node.getStart(serverSf))
        violations.push(`${serverPath}:${line + 1}: MCP description contains Chinese`)
      }
    }
    ts.forEachChild(node, visitServer)
  }
  visitServer(serverSf)

  // 2. Kernel string/template literals (excluding regex literals and the
  // human-prefilled closeoutPrompt template in plugin/kernel/tasks.ts).
  const kernelFiles = await walkTsFiles(join(REPO, 'plugin', 'kernel'), 'plugin/kernel', false)
  for (const file of kernelFiles) {
    const sf = parseSourceFile(file.relPath, file.text)
    const isInsideCloseoutPrompt = (node: ts.Node): boolean => {
      let cur: ts.Node | undefined = node.parent
      while (cur !== undefined) {
        if (ts.isVariableDeclaration(cur) && ts.isIdentifier(cur.name) && cur.name.text === 'closeoutPrompt') {
          return true
        }
        cur = cur.parent
      }
      return false
    }
    const visitKernel = (node: ts.Node): void => {
      if (
        (ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) ||
          ts.isTemplateTail(node)) &&
        HAN_PATTERN.test(node.text) &&
        !isInsideCloseoutPrompt(node)
      ) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
        violations.push(`${file.relPath}:${line + 1}: kernel string literal contains Chinese`)
      }
      ts.forEachChild(node, visitKernel)
    }
    visitKernel(sf)
  }

  // 3. Human-facing CLI USAGE declarations carry Chinese usage instructions.
  for (const rel of ['plugin/server/main.ts', 'plugin/cli/main.ts', 'plugin/cli/end-session.ts', 'plugin/cli/codex.ts']) {
    const text = await readFile(join(REPO, rel), 'utf8')
    const sf = parseSourceFile(rel, text)
    let foundUsage = false
    const visitCli = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'USAGE' && node.initializer) {
        foundUsage = true
        if (!HAN_PATTERN.test(node.initializer.getText(sf))) {
          violations.push(`${rel}: USAGE constant must include Chinese usage instructions`)
        }
      }
      ts.forEachChild(node, visitCli)
    }
    visitCli(sf)
    if (!foundUsage) violations.push(`${rel}: missing USAGE constant`)
  }

  assert.deepEqual(violations, [])
})


// Every test launching a Deck runtime entrypoint passes an explicit `env` (so
// real ~/.matt-deck, ~/.codex, and ~/.agents are never touched), and no repo
// code uses broad pattern kills (`pkill` / `killall`).
test('tests pass explicit env when spawning Deck entrypoints and repo code never calls pkill or killall', async () => {
  const testFiles = await walkTsFiles(join(REPO, 'tests'), 'tests', true)
  const violations: string[] = []
  const DECK_ENTRYPOINT_TOKEN =
    /\b(?:SERVER|CLI|END_SESSION|CODEX|CODEX_CLI|INSTALL_SCRIPT)\b|(?:server\/main|cli\/(?:main|end-session|codex)|install-codex)\.(?:ts|sh)/

  for (const file of testFiles) {
    const sf = parseSourceFile(file.relPath, file.text)
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = ts.isIdentifier(node.expression) ? node.expression.text : undefined
        if (
          (callee === 'spawn' || callee === 'execFile' || callee === 'execFileAsync' || callee === 'exec') &&
          node.arguments.length >= 2
        ) {
          const targetText = `${node.arguments[0]!.getText(sf)} ${node.arguments[1]!.getText(sf)}`
          if (DECK_ENTRYPOINT_TOKEN.test(targetText)) {
            const opts = node.arguments[2]
            const hasEnv =
              opts !== undefined &&
              (!ts.isObjectLiteralExpression(opts) ||
                opts.properties.some(
                  prop =>
                    (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'env') ||
                    (ts.isShorthandPropertyAssignment(prop) && prop.name.text === 'env') ||
                    ts.isSpreadAssignment(prop),
                ))
            if (!hasEnv) {
              const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
              violations.push(`${file.relPath}:${line + 1}: ${callee}(...) launches Deck entrypoint without explicit env`)
            }
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  assert.deepEqual(violations, [])

  const foundKills = await execFileAsync(
    'git',
    [
      'grep',
      '-nE',
      '(^|[^A-Za-z0-9_-])(pkill|killall)([^A-Za-z0-9_-]|$)',
      '--',
      'plugin/',
      'scripts/',
      'tests/',
      '.githooks/',
      '.github/',
      ':!tests/conventions.test.ts',
    ],
    { cwd: REPO },
  ).then(
    ({ stdout }) => stdout,
    (error: any) => {
      if (error.code !== 1) throw error
      return ''
    },
  )
  assert.equal(foundKills, '')
})

// Network paths in tests must target 127.0.0.1 / localhost / [::1] loopback
// only; timing tests measure CPU usage rather than wall-clock performance.now();
// and plugin/codex/pane.html loads zero external resources.
test('tests use loopback-only HTTP and CPU-time measurements, and Codex pane.html has zero external resource URLs', async () => {
  const testFiles = [
    ...(await walkTsFiles(join(REPO, 'tests'), 'tests', true)).filter(f => f.relPath !== 'tests/conventions.test.ts'),
    {
      fullPath: join(REPO, 'plugin', 'hooks', 'register.test.tsx'),
      relPath: 'plugin/hooks/register.test.tsx',
      text: await readFile(join(REPO, 'plugin', 'hooks', 'register.test.tsx'), 'utf8'),
    },
  ]
  const violations: string[] = []
  const LOOPBACK_URL = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i

  for (const file of testFiles) {
    const sf = parseSourceFile(file.relPath, file.text)
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const exprText = node.expression.getText(sf)
        if (exprText === 'performance.now') {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
          violations.push(`${file.relPath}:${line + 1}: use process.cpuUsage() or ps CPU time instead of performance.now()`)
        }
        if (
          (exprText === 'fetch' ||
            exprText === 'http.get' ||
            exprText === 'http.request' ||
            exprText === 'https.get' ||
            exprText === 'https.request') &&
          node.arguments.length > 0
        ) {
          const firstArg = node.arguments[0]!
          if (ts.isStringLiteral(firstArg) || ts.isNoSubstitutionTemplateLiteral(firstArg)) {
            if (/^https?:\/\//i.test(firstArg.text) && !LOOPBACK_URL.test(firstArg.text)) {
              const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
              violations.push(`${file.relPath}:${line + 1}: non-loopback HTTP request to ${firstArg.text}`)
            }
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  assert.deepEqual(violations, [])

  const paneHtml = await readFile(join(REPO, 'plugin', 'codex', 'pane.html'), 'utf8')
  assert.doesNotMatch(paneHtml, /\b(?:src|srcset|href)\s*=|url\(|@import|@font-face|https?:/)
})

// Canonical five-role triage vocabulary and two-role waiting subset stay in
// lockstep across the kernel, Claude Code Pane, and Codex tab Pane.
test('canonical five-role triage vocabulary and waiting subset match across kernel and both Panes', async () => {
  const expectedRoles = ['needs-triage', 'needs-info', 'ready-for-agent', 'ready-for-human', 'wontfix']
  const expectedWaiting = ['needs-triage', 'needs-info']

  const extractStringArray = (text: string, constName: string): string[] => {
    const match = new RegExp(`const\\s+${constName}(?:\\s*:[^=]+)?\\s*=\\s*\\[([^\\]]+)\\]`).exec(text)
    assert.ok(match !== null, `missing ${constName}`)
    return [...match[1]!.matchAll(/['"]([^'"]+)['"]/g)].map(m => m[1]!)
  }

  const kernelLocal = await readFile(join(REPO, 'plugin', 'kernel', 'local-markdown.ts'), 'utf8')
  const claudePane = await readFile(join(REPO, 'plugin', 'hooks', 'pane.tsx'), 'utf8')
  const codexPane = await readFile(join(REPO, 'plugin', 'codex', 'pane.html'), 'utf8')

  assert.deepEqual(extractStringArray(kernelLocal, 'CANONICAL_TRIAGE_ROLES'), expectedRoles)
  assert.deepEqual(extractStringArray(kernelLocal, 'WAITING_TRIAGE_ROLES'), expectedWaiting)
  assert.deepEqual(extractStringArray(claudePane, 'TRIAGE_LABELS'), expectedRoles)
  assert.deepEqual(extractStringArray(claudePane, 'WAITING_LABELS'), expectedWaiting)
  assert.deepEqual(extractStringArray(codexPane, 'TRIAGE_LABELS'), expectedRoles)
  assert.deepEqual(extractStringArray(codexPane, 'WAITING_LABELS'), expectedWaiting)
})

// Domain vocabulary guardrail: human-facing UI, CLI, and configure skill copy
// must use canonical Matt Deck terms and avoid forbidden synonyms.
const FORBIDDEN_DOMAIN_SYNONYMS = [
  '工作台',
  '看板',
  '侧边栏',
  '侧栏',
  '线程标签页',
  '会话标签页',
  '浮窗',
  '外置面板',
  '绑定会话',
  '工作副本',
  '工作树',
  '任务库',
  '工单',
  '子票',
  '子 issue',
  '规格容器',
  '探索地图',
  '路线图',
  '完成证明',
  '验收通过',
] as const

test('human-facing UI, CLI, and configure skill copy avoid forbidden domain synonyms', async () => {
  const cliDir = join(REPO, 'plugin', 'cli')
  const cliFiles = (await readdir(cliDir))
    .filter(name => name.endsWith('.ts'))
    .sort()
    .map(name => `plugin/cli/${name}`)
  const targets = [
    'plugin/hooks/pane.tsx',
    'plugin/codex/pane.html',
    'plugin/skills/configure/SKILL.md',
    ...cliFiles,
  ]

  const violations: string[] = []
  for (const rel of targets) {
    const lines = (await readFile(join(REPO, rel), 'utf8')).split(/\r?\n/)
    lines.forEach((line, index) => {
      for (const forbidden of FORBIDDEN_DOMAIN_SYNONYMS) {
        if (line.includes(forbidden)) {
          violations.push(`${rel}:${index + 1}: contains forbidden domain synonym "${forbidden}"`)
        }
      }
    })
  }

  assert.deepEqual(violations, [])
})

// Post-ablation ratchet: prevent dead speculative validators/wrappers in
// `plugin/hooks/mcp.ts` that neither `register.tsx` nor `pane.tsx` consumes.
test('every runtime export of plugin/hooks/mcp.ts is consumed by production Mod files', async () => {
  const mcpText = await readFile(join(REPO, 'plugin', 'hooks', 'mcp.ts'), 'utf8')
  const mcpSf = parseSourceFile('plugin/hooks/mcp.ts', mcpText)
  const exportedValues: string[] = []

  for (const stmt of mcpSf.statements) {
    if (
      ts.isVariableStatement(stmt) &&
      stmt.modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) exportedValues.push(decl.name.text)
      }
    } else if (
      ts.isFunctionDeclaration(stmt) &&
      stmt.modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword) &&
      stmt.name
    ) {
      exportedValues.push(stmt.name.text)
    }
  }

  const importedInMod = new Set<string>()
  for (const rel of ['plugin/hooks/register.tsx', 'plugin/hooks/pane.tsx']) {
    const text = await readFile(join(REPO, rel), 'utf8')
    const sf = parseSourceFile(rel, text)
    for (const stmt of sf.statements) {
      if (
        ts.isImportDeclaration(stmt) &&
        ts.isStringLiteral(stmt.moduleSpecifier) &&
        /^\.\/mcp(?:\.ts)?$/.test(stmt.moduleSpecifier.text) &&
        stmt.importClause?.isTypeOnly !== true &&
        stmt.importClause?.namedBindings &&
        ts.isNamedImports(stmt.importClause.namedBindings)
      ) {
        for (const el of stmt.importClause.namedBindings.elements) {
          if (!el.isTypeOnly) {
            importedInMod.add((el.propertyName ?? el.name).text)
          }
        }
      }
    }
  }

  const unusedExports = exportedValues.filter(name => !importedInMod.has(name))
  assert.deepEqual(unusedExports, [])
})
