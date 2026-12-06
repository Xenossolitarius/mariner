import { InvalidArgumentError, program } from 'commander'
import { parseDuration } from '../../server/releases/prune-options'
import { INVALID_SHARE } from '../messages'
import { INVALID_EXPIRES } from '../messages/releases'
import { addExamples } from './help'
import type { DistOptions, RestoreOptions, SignOptions } from '../releases/actions'
import { distOption, jsonOption, parseReleaseId, rootBaseDefaultOption } from './options'

/** `--canary <percent>`: a number from 0 to 100 */
export const parseShare = (value: string) => {
  const share = Number(value.trim().replace(/%$/, ''))
  if (value.trim() === '' || !Number.isFinite(share) || share < 0 || share > 100) {
    throw new InvalidArgumentError(INVALID_SHARE)
  }
  return share
}

/** `--expires <duration>`: `30m`, `12h`, `7d` (at least a minute) → milliseconds */
export const parseExpires = (value: string) => {
  const ms = parseDuration(value)
  if (ms === undefined || ms < 60_000) throw new InvalidArgumentError(INVALID_EXPIRES)
  return ms
}

/** The actions are a chunk of their own: the CLI starts without them */
const actions = () => import('../releases/actions')

/**
 * `sail releases [app]`: each app's releases (or one app's), newest first, then the shared packages'
 * (`_shared`: only those; `vue@3`: one package's); `--json` for scripts
 */
export const releases = async (app: string | undefined, options: DistOptions & { json?: true }) =>
  (await actions()).releases(app, options)

/**
 * `sail rollback <app> [id]`: the app goes back to a release by rewriting its own files from it. Without an
 * id: while a canary runs, the canary stops (the live release stays); otherwise the release live before.
 * `--with-shared`: with the shared packages of its build. A shared package (`vue@3`): its earlier build, for
 * every app
 */
export const rollback = async (app: string, id: string | undefined, options: RestoreOptions) =>
  (await actions()).rollback(app, id, options)

/**
 * `sail promote <app> <id>`: the release goes live (and the app's canary ends). `--canary <percent>`:
 * the release is a canary for that share of users instead (`sail serve`); `--canary 0` stops it.
 * `--with-shared` and a shared package as `sail rollback` takes them
 */
export const promote = async (app: string, id: string, options: RestoreOptions & { canary?: number }) =>
  (await actions()).promote(app, id, options)

// Positional options (the program's too, commands/index.ts): `--rootBase`, `--dist` and `--json` after `sign`
// are sign's (commander gives a parent's options precedence wherever they stand otherwise)
const releasesCommand = program
  .command('releases [app]')
  .description('List the releases of the built Micro Frontends (each sail build records one per app)')
  .enablePositionalOptions()
rootBaseDefaultOption(releasesCommand, 'Base path the navigators are served from')
distOption(releasesCommand)
jsonOption(releasesCommand, 'Print the releases as JSON on stdout, for scripts')
addExamples(releasesCommand, [
  ['sail releases', "every app's releases, the live one marked, then the shared packages'"],
  ['sail releases app1 --json', "app1's, for a script"],
  ['sail releases _shared', "the shared packages' builds (sail releases vue@3: one package's)"],
]).action(releases)

/** `sail releases sign <app> <id>`: an override signed with `SAIL_OVERRIDE_SECRET` (`sail serve --overrides`) */
export const sign = async (app: string, id: string, options: SignOptions) => {
  await (await actions()).sign(app, id, options)
}

const signCommand = releasesCommand
  .command('sign')
  .description('Sign an override of a release, for sail serve --overrides with SAIL_OVERRIDE_SECRET set')
  .argument('<app>', 'The app')
  .argument('<id>', 'The release', parseReleaseId)
signCommand.option(
  '--expires <duration>',
  'How long it is good for: 30m, 12h, 7d (default 24h)',
  parseExpires,
  86_400_000,
)
rootBaseDefaultOption(signCommand, 'Base path the navigators are served from (for the endpoint link)')
distOption(signCommand)
jsonOption(signCommand, 'Print the signed override (value, header, endpoint, expiry) as JSON on stdout')
addExamples(signCommand, [
  ['sail releases sign app1 pr-123', 'good for 24 hours: the header value and the endpoint link'],
  ['sail releases sign app1 pr-123 --expires 2h --json', 'for a script'],
]).action(sign)

const WITH_SHARED =
  'With the shared packages of its build, not the ones the dir has (the app loads its own copy of each)'

const rollbackCommand = program
  .command('rollback <app> [id]')
  .description(
    'Make an earlier release of an app live again (a canary running: stop it), or of a shared package (vue@3) for every app',
  )
rollbackCommand.option('--with-shared', WITH_SHARED)
rootBaseDefaultOption(rollbackCommand, 'Base path the navigators are served from')
distOption(rollbackCommand)
addExamples(rollbackCommand, [
  ['sail rollback app1', 'the release live before this one (or stop a canary)'],
  ['sail rollback app1 v1.3.2', 'a release by id'],
  ['sail rollback app1 v1.3.2 --with-shared', 'with the shared packages it was built with'],
  ['sail rollback vue@3', 'the build of vue@3 live before this one, for every app'],
  ['sail rollback app1 --dist build --rootBase mfe', 'a dist dir elsewhere'],
]).action(rollback)

const promoteCommand = program
  .command('promote <app> <id>')
  .description(
    'Make a release of an app live, or a canary for a share of users (sail serve); or of a shared package (vue@3) for every app',
  )
promoteCommand.option('--canary <percent>', 'Give the release to this share of users only (0 stops it)', parseShare)
promoteCommand.option('--with-shared', WITH_SHARED)
rootBaseDefaultOption(promoteCommand, 'Base path the navigators are served from')
distOption(promoteCommand)
addExamples(promoteCommand, [
  ['sail promote app1 pr-123', 'pr-123 is live'],
  ['sail promote app1 v1.4.1 --canary 10', '10% of users get v1.4.1 (sail serve)'],
  ['sail promote app1 v1.4.1 --canary 0', 'stop the canary'],
  ['sail promote vue@3 20261206-101500-3fa94c1e', 'that build of vue@3 is live for every app'],
]).action(promote)
