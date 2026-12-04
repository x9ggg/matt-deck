// Rules of this repository that a mistake would break without another test
// noticing.
import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

const REPO = join(import.meta.dirname, '..')

// The repository is public. `.githooks/pre-push` reads the same paths.
test('no tracked file holds a path of the machine it was written on', async () => {
  const found = await promisify(execFile)('git', ['grep', '-nIE', '-f', '.githooks/private-paths', '--', '.'], {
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

// Shell scripts under scripts/ must parse cleanly under POSIX `sh -n`.
test('all shell scripts under scripts/ pass POSIX sh -n syntax check', async () => {
  const scriptsDir = join(REPO, 'scripts')
  const shellScripts = (await readdir(scriptsDir)).filter(name => name.endsWith('.sh')).sort()

  assert.ok(shellScripts.length > 0, 'expected at least one shell script under scripts/')
  for (const name of shellScripts) {
    await promisify(execFile)('sh', ['-n', join(scriptsDir, name)])
  }
})

// Error constructors whose `message` sits at argument index 1 (`(kind, message)`).
const SECOND_ARG_MESSAGE_ERRORS = new Set(['TaskSourceError', 'SkillSourceError'])

const findChineseErrorMessages = (relPath: string, sourceText: string): string[] => {
  const kind = relPath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sourceFile = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.Latest, true, kind)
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
        /[\u4e00-\u9fff]/.test(node.text)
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
// English (CODING_STANDARDS.md); human-facing Chinese belongs in CLI output or
// CliError's second `display` argument.
test('plugin source files keep thrown Error messages in English', async () => {
  const pluginDir = join(REPO, 'plugin')
  const violations: string[] = []

  const walk = async (dir: string, relDir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || rel === '.claude-plugin/types') continue
        await walk(join(dir, entry.name), rel)
      } else if (
        /\.(?:ts|tsx)$/.test(entry.name) &&
        !entry.name.endsWith('.d.ts') &&
        !/\.(?:test|spec)\.[^./]+$/i.test(entry.name)
      ) {
        const text = await readFile(join(dir, entry.name), 'utf8')
        violations.push(...findChineseErrorMessages(`plugin/${rel}`, text))
      }
    }
  }

  await walk(pluginDir, '')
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
