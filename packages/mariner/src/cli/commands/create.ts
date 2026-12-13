import { Option, program, type Command } from 'commander'
import { FLEET_MODES, FRAMEWORKS, LANGUAGES } from '../create/choices'
import type { CreateOptions } from '../create/create'
import { addExamples } from './help'
import { parseNames, yesOption } from './options'

const command = program
  .command('create')
  .description(
    'Create an app from a template: Vue, React, Preact, Svelte, Solid, Lit or plain JavaScript, in TypeScript or JavaScript',
  )
  .argument('[name]', 'the app name: its folder, package name and URL (/{name}/navigator.js)')
  .addOption(
    new Option('--framework <framework>', 'Vue, React, Preact, Svelte, Solid, Lit, or none').choices(FRAMEWORKS),
  )
  .addOption(new Option('--language <language>', 'TypeScript or JavaScript (default: ts)').choices(LANGUAGES))
  .addOption(new Option('--ts', 'TypeScript (--language ts)').conflicts(['js', 'language']))
  .addOption(new Option('--js', 'JavaScript (--language js)').conflicts(['language']))
  .addOption(new Option('--fleet <fleet>', 'Join a fleet of the fleet config').conflicts('newFleet'))
  .option('--new-fleet <fleet>', 'Start a new fleet with the app in the fleet config')
  .addOption(new Option('--fleet-mode <mode>', "The new fleet's mode (default: isolated)").choices(FLEET_MODES))
  .option('--shared <packages>', 'Dependencies to share by URL (shared in mariner.config): vue,pinia', parseNames)
  .option('--cargo', 'Add a sample cargo (server data) and its useCargo()')
  .option('--ssr', 'Render it on the server: ssr: true in its mariner.config (experimental)')
  .option('--dir <path>', "The app's folder (default: next to the other apps)")
yesOption(command, 'Never prompt: the defaults for what the flags leave out (TypeScript, no fleet…)')

addExamples(command, [
  ['sail create', 'asks the name, folder, framework, language, fleet, shared dependencies, cargo, server rendering'],
  ['sail create my-app --framework vue --yes', 'a Vue + TypeScript app next to the other apps'],
  ['sail create shop --framework react --js --fleet standalone --yes', 'React in JavaScript, in a fleet'],
  ['sail create panel --framework vue --shared vue,pinia --cargo --yes', 'sharing Vue and Pinia, with a cargo'],
  ['sail create feed --framework react --ssr --yes', 'rendered on the server (experimental)'],
  ['sail create widget --framework vanilla --new-fleet widgets --fleet-mode shared --yes', 'in a new shared fleet'],
]).action(async (name: string | undefined, options: CreateOptions, self: Command) => {
  // The templates and the questions are a chunk of their own: no other command loads them
  const { create } = await import('../create/create')
  await create(name, options, self)
})
