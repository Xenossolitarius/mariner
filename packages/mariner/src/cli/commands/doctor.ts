import { program } from 'commander'
import { DEV_SERVER_DEFAULTS } from '../../server/dev/defaults'
import type { DoctorOptions } from '../doctor/doctor'
import { addExamples } from './help'
import { distOption, hostnameOption, jsonOption, portOption, rootBaseDefaultOption } from './options'

const command = program
  .command('doctor')
  .description('Check the workspace: Node, apps and configs, fleets, shared dependencies, dev ports, types, build')
portOption(command, DEV_SERVER_DEFAULTS.port)
hostnameOption(command, DEV_SERVER_DEFAULTS.hostname)
distOption(command)
rootBaseDefaultOption(command, 'Base path of the build to check ({dist}/{rootBase})')
jsonOption(command, 'Print the report as JSON on stdout (the checklist goes to stderr), for CI')
addExamples(command, [
  ['sail doctor', 'every check, with a fix for each problem'],
  ['sail doctor --port 4000', 'the dev port to check (and its HMR ports)'],
  ['sail doctor --json > doctor.json', 'the report for CI; exit code 1 when a check fails'],
]).action(async (options: DoctorOptions) => {
  // The checks are a chunk of their own: no other command loads them
  const { doctor } = await import('../doctor/doctor')
  await doctor(options)
})
