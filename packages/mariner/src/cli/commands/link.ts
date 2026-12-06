import { program } from 'commander'
import fs from 'node:fs'
import path from 'node:path'
import { indexSharedDir } from '../../server/shared/shared-dir'
import { CliError } from '../errors'
import {
  ALREADY_LINKED,
  LINK_PROBLEMS,
  LINK_PROBLEMS_HINT,
  LINK_WARNINGS,
  LINKED_DIST,
  NO_BUILD,
  NO_BUILD_HINT,
  NO_BUILT_NAVIGATORS,
} from '../messages'
import { ui } from '../ui'
import { addExamples } from './help'
import { distOption, rootBaseDefaultOption } from './options'

/**
 * `sail link`: the link step of `sail build` over a dist dir merged from separate builds. Every import of a
 * shared package names its content-hashed module; a dir that is linked already does not change. Nothing is
 * written when an app imports a navigator or a shared module the dir does not have.
 */
export const link = async (options: { rootBase: string; dist: string }) => {
  const distRoot = path.resolve(options.dist, options.rootBase)
  const dir = path.relative(process.cwd(), distRoot) || '.'
  if (!fs.existsSync(distRoot)) throw new CliError(NO_BUILD(dir), NO_BUILD_HINT)

  // A chunk of its own: the other commands do not load it
  const { linkDist, linkProblems, linkWarnings } = await import('../../server/link/link')
  // A dist dir merged from separate builds: index the shared packages it now holds
  await indexSharedDir(distRoot)
  const check = await linkDist({ distRoot, rootBase: options.rootBase, dryRun: true })
  if (check.apps.length === 0) throw new CliError(NO_BUILT_NAVIGATORS(distRoot), NO_BUILD_HINT)
  const problems = linkProblems(check)
  if (problems.length > 0) throw new CliError(LINK_PROBLEMS(problems), LINK_PROBLEMS_HINT)

  const result = await linkDist({ distRoot, rootBase: options.rootBase })
  const warnings = linkWarnings(result)
  if (warnings.length > 0) ui.warn(LINK_WARNINGS(warnings))
  const changed = result.changed.length > 0 || result.pointersRemoved.length > 0 || result.removedImportMap
  ui.outro(changed ? LINKED_DIST(dir, result) : ALREADY_LINKED(dir, result))
}

const command = program
  .command('link')
  .description('Link built Micro Frontends to the shared dependencies of their dist dir (sail build does it)')
rootBaseDefaultOption(command, 'Base path the navigators are served from')
distOption(command)
addExamples(command, [
  ['sail link', 'link dist/ (after copying builds into it)'],
  ['sail link --dist dist --rootBase mfe', 'a merged dist, served from /mfe/'],
]).action(link)
