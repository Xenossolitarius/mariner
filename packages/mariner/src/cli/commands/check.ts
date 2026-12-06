import { program } from 'commander'
import type { CheckOptions } from '../check/check'
import { addExamples } from './help'
import { distOption, jsonOption, rootBaseDefaultOption } from './options'

const command = program
  .command('check')
  .description("Check what the built apps import from each other's navigators against what they export")
  .option(
    '--against <dir|url>',
    'Also the apps deployed there (a dist dir, or the URL they are served from), both ways',
  )
command
  .option(
    '--types',
    'Also the type of each name imported, against the one the importer was built against (sail build --types)',
  )
  .option('--all-releases', 'Every release the dist dir keeps, not only the live one and a canary (overrides run any)')
distOption(command)
rootBaseDefaultOption(command, 'Base path of the build to check ({dist}/{rootBase})')
jsonOption(command, 'Print the report as JSON on stdout, for CI')
addExamples(command, [
  ['sail check', 'every app of dist/ and its canary, against each other'],
  ['sail check --against https://cdn.example.com/mfe', 'what deploying dist/ there would break, both ways'],
  ['sail check --types', 'the types too: a name kept with another signature (apps built with --types)'],
  ['sail check --all-releases', 'every release kept, which an override may run'],
  ['sail check --json', 'the report for CI; exit code 1 when an import is not exported (or its type changed)'],
]).action(async (options: CheckOptions) => {
  // A chunk of its own: no other command loads it
  const { check } = await import('../check/check')
  await check(options)
})
